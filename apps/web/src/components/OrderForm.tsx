import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { DEFAULT_ONE_TAP_SHARES, type MarketDto, type SideName, escrowFor, formatUsdc, oneTapTick } from "@backr/sdk";
import { api, useWalletInfo } from "../api";
import { haptic } from "../telegram";
import { useBackrWallet } from "../wallet";
import { useToast } from "../toast";

export function OrderForm({ market, initialSide, initialShares, oneTap, onSideChange }: { market: MarketDto; initialSide?: SideName; initialShares?: number; oneTap?: boolean; onSideChange?: (side: SideName) => void }) {
  const qc = useQueryClient();
  const { success } = useToast();
  const { signer, address, createBurner } = useBackrWallet();
  const { data: wallet } = useWalletInfo(address ?? undefined);
  const [side, setSide] = useState<SideName>(initialSide ?? "YES");
  const [tick, setTick] = useState(() => oneTapTick(market, initialSide ?? "YES"));
  const [shares, setShares] = useState(initialShares && initialShares > 0 ? initialShares : DEFAULT_ONE_TAP_SHARES);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  // follow the market price until the user adjusts the slider
  useEffect(() => {
    if (!touched) setTick(oneTapTick(market, side));
  }, [market.lastPrice, market.fairTick, side, touched]);
  useEffect(() => {
    if (initialSide) {
      setSide(initialSide);
      setTick(oneTapTick(market, initialSide));
      setTouched(false);
    }
  }, [initialSide, market.id]);

  const qty = Math.round(shares * 1e6);
  const escrow = qty > 0 ? escrowFor(qty, tick) : 0;
  const payout = qty;
  const tradable = market.status === "open" || market.status === "proposed";
  const insufficient = wallet != null && wallet.usdc < escrow;
  const creatorNo = market.commitment?.creator === address && side === "NO";

  async function submit() {
    if (!signer) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.placeOrder(signer, { marketId: market.id, side, limitTick: tick, shares });
      haptic("success");
      success(`${side} order submitted for round ${(r.order?.round ?? 0) + 1}.`);
      void qc.invalidateQueries();
    } catch (e) {
      haptic("error");
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!tradable) return null;

  return (
    <div id="order-ticket" className={`card order-form ${oneTap ? "one-tap" : ""}`}>
      {oneTap && <p className="muted small">One tap: pre-filled at the last price + 2¢. Confirm or adjust.</p>}
      <div className="seg">
        {(["YES", "NO"] as SideName[]).map((s) => (
          <button
            key={s}
            className={`seg-btn ${s.toLowerCase()} ${side === s ? "on" : ""}`}
            type="button"
            aria-pressed={side === s}
            onClick={() => {
              setSide(s);
              setTick(oneTapTick(market, s));
              setTouched(false);
              onSideChange?.(s);
              haptic("tap");
            }}
          >
            Buy {s}
          </button>
        ))}
      </div>
      {creatorNo && <p className="muted small">You created this commitment, so you cannot buy NO. You can still view its price.</p>}
      {!signer ? <>
        <div className="trade-selection-preview"><span>Suggested {side} limit</span><strong>{tick}¢</strong></div>
        <p>Trade with a devnet wallet. One tap creates it and adds 100 test USDC. Fees are paid for you.</p>
        <button className="btn primary block" type="button" onClick={() => void createBurner()}>Create wallet to trade {side}</button>
        <p className="muted small">Or connect Phantom / Solflare on the Wallet page.</p>
      </> : <>
      <label className="field">
        <span>
          Limit price <b>{tick}¢</b> <span className="muted small">(you never pay more; usually less)</span>
        </span>
        <input
          type="range"
          min={1}
          max={99}
          value={tick}
          onChange={(e) => {
            setTick(Number(e.target.value));
            setTouched(true);
          }}
        />
      </label>
      <label className="field">
        <span>Shares (each pays $1 if {side} wins)</span>
        <div className="row">
          {[1, 5, 10, 25].map((n) => (
            <button key={n} className={`chip ${shares === n ? "on" : ""}`} onClick={() => setShares(n)}>
              {n}
            </button>
          ))}
          <input type="number" min={0.1} step={0.1} value={shares} onChange={(e) => setShares(Number(e.target.value))} className="qty" />
        </div>
      </label>
      <div className="preview">
        <div>
          <span className="muted">Max cost (escrow)</span>
          <b>${formatUsdc(escrow)}</b>
        </div>
        <div>
          <span className="muted">Pays if {side}</span>
          <b>${formatUsdc(payout)}</b>
        </div>
        <div>
          <span className="muted">Balance</span>
          <b>${formatUsdc(wallet?.usdc ?? 0)}</b>
        </div>
      </div>
      <button className={`btn block ${side === "YES" ? "yes" : "no"}`} disabled={busy || shares <= 0 || insufficient || creatorNo} onClick={() => void submit()}>
        {creatorNo ? "Creators cannot buy NO" : busy ? "Signing…" : insufficient ? "Not enough test USDC" : `Confirm ${side} at up to ${tick}¢`}
      </button>
      {error && <p className="err small" role="alert">{error}</p>}
      </>}
    </div>
  );
}
