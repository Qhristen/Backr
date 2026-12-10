import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { formatUsdc } from "@backr/sdk";
import { api, useConfig, useWalletInfo } from "../api";
import { inTelegram } from "../telegram";
import { useToast } from "../toast";
import { useBackrWallet, walletErrorText } from "../wallet";

export const shortAddress = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
export const explorerAddress = (a: string, cluster = "devnet") => `https://explorer.solana.com/address/${a}?cluster=${cluster}`;

/** Copy, faucet and explorer actions shared by the header menu and the wallet page. */
export function useWalletActions() {
  const { address } = useBackrWallet();
  const { success } = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copyAddress = async () => {
    if (!address) return;
    await navigator.clipboard.writeText(address).catch(() => undefined);
    success("Address copied.");
  };
  const topUp = async () => {
    if (!address) return;
    setBusy(true);
    setError(null);
    try {
      await api.faucet(address);
      success("Test USDC added.");
      void qc.invalidateQueries({ queryKey: ["wallet"] });
    } catch (e) {
      setError(walletErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { copyAddress, topUp, busy, error };
}

/** Options shown when no wallet is connected. */
export function ConnectOptions({ onDone }: { onDone?: () => void }) {
  const { createBurner } = useBackrWallet();
  const { setVisible } = useWalletModal();
  const [busy, setBusy] = useState(false);
  return (
    <div className="connect-options">
      <button
        className="connect-option primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await createBurner();
          setBusy(false);
          onDone?.();
        }}
      >
        <b>{busy ? "Creating wallet…" : "Create an instant wallet"}</b>
        <span>Ready in one click, with 100 test USDC. Saved in this browser.</span>
      </button>
      {!inTelegram && (
        <button
          className="connect-option"
          onClick={() => {
            setVisible(true);
            onDone?.();
          }}
        >
          <b>Connect Phantom or Solflare</b>
          <span>Use your own wallet, switched to devnet.</span>
        </button>
      )}
      <p className="small muted">Devnet only, with test USDC. Backr pays the network fees, so you need no SOL.</p>
    </div>
  );
}

/** Header wallet button with a dropdown: connect options, or balance and actions. */
export function WalletMenu() {
  const { address, kind, disconnectExternal } = useBackrWallet();
  const { data } = useWalletInfo(address ?? undefined);
  const { data: cfg } = useConfig();
  const { copyAddress, topUp, busy, error } = useWalletActions();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const close = () => setOpen(false);
  return (
    <div className="wallet-menu" ref={ref}>
      <button className="wallet-chip" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {address ? (
          <>
            <span className="wallet-balance">${formatUsdc(data?.usdc ?? 0)}</span>
            <span className="wallet-address">{shortAddress(address)}</span>
          </>
        ) : (
          "Connect wallet"
        )}
      </button>
      {open && (
        <div className="wallet-pop card" role="dialog" aria-label="Wallet">
          {!address ? (
            <>
              <h3>Connect a wallet</h3>
              <ConnectOptions onDone={close} />
            </>
          ) : (
            <>
              <div className="wallet-pop-head">
                <span className="small muted">{kind === "burner" ? "Instant wallet (this browser)" : "Your wallet"}</span>
                <b className="wallet-pop-balance">${formatUsdc(data?.usdc ?? 0)} <span className="small muted">test USDC</span></b>
                <button className="wallet-pop-address mono" onClick={() => void copyAddress()} title="Copy address">
                  {shortAddress(address)} <span className="small muted">Copy</span>
                </button>
              </div>
              <div className="wallet-pop-actions">
                <button className="btn small" disabled={busy} onClick={() => void topUp()}>{busy ? "Adding…" : "Get test USDC"}</button>
                {cfg?.mode === "solana" && (
                  <a className="btn small" href={explorerAddress(address, cfg.cluster)} target="_blank" rel="noreferrer">Explorer</a>
                )}
              </div>
              {error && <p className="small err">{error}</p>}
              <nav className="wallet-pop-links">
                <Link to="/portfolio" onClick={close}>Portfolio</Link>
                <Link to="/wallet" onClick={close}>{kind === "burner" ? "Back up or manage wallet" : "Wallet settings"}</Link>
                {kind === "external" && (
                  <button
                    onClick={() => {
                      void disconnectExternal();
                      close();
                    }}
                  >
                    Disconnect
                  </button>
                )}
              </nav>
            </>
          )}
        </div>
      )}
    </div>
  );
}
