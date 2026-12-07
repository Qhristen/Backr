import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { formatShares, formatUsdc } from "@backr/sdk";
import { api, useAgents, useAllMarkets, useConfig, useLeaderboard, useOrders, usePositions, useWalletInfo } from "../api";
import { signedUsd, usd } from "../components/ui";
import { inTelegram } from "../telegram";
import { useBackrWallet } from "../wallet";
import { useToast } from "../toast";

export function Portfolio() {
  const { address } = useBackrWallet();
  const { data: positions } = usePositions(address ?? undefined);
  const { data: orders } = useOrders(address ?? undefined);
  const { data: w } = useWalletInfo(address ?? undefined);
  const { data: markets } = useAllMarkets();
  if (!address)
    return (
      <div className="page">
        <div className="page-title"><span className="eyebrow">Your account</span><h1>Portfolio</h1><p>Track your orders, positions, and commitment stakes.</p></div>
        <section className="card empty-panel"><h2>Connect a wallet to see your portfolio</h2><p>Your positions and trade history will appear here.</p><Link className="btn primary" to="/wallet">Create or connect a wallet</Link></section>
      </div>
    );
  const total = (positions ?? []).reduce((s, p) => s + p.pnl, 0);
  const openOrders = (orders ?? []).filter((o) => o.status === "open");
  const heldStakes = (markets ?? []).filter((m) => m.commitment?.creator === address && !["finalized", "voided", "expired"].includes(m.status)).reduce((sum, m) => sum + (m.commitment?.stake ?? 0), 0);
  return (
    <div className="page">
      <div className="page-title"><span className="eyebrow">Your account</span><h1>Portfolio</h1><p>Track your orders, positions, and commitment stakes.</p></div>
      <section className="account-overview">
        <div className="overview-cell"><span>Available funds</span><strong>{usd(w?.usdc ?? 0)}</strong></div>
        <div className="overview-cell"><span>Total P&amp;L</span><strong className={total >= 0 ? "ok" : "err"}>{signedUsd(total)}</strong></div>
        <div className="overview-cell"><span>Open orders</span><strong>{openOrders.length}</strong></div>
        <div className="overview-cell"><span>Creator stakes held</span><strong>{usd(heldStakes)}</strong></div>
      </section>
      <p className="muted small">
        The keeper processes fills, refunds, and payouts. To exit before resolution, buy the opposite side in an auction. Matched YES and NO shares merge into $1.
      </p>
      <h2>Your commitments</h2>
      <div className="grid">{(markets ?? []).filter((m) => m.commitment?.creator === address).map((m) => <Link key={m.id} className="card" to={`/m/${encodeURIComponent(m.id)}`}><b>{m.question}</b><p className="muted small">{m.status} · {m.commitment?.progress} / {m.commitment?.target} {m.commitment?.unit}</p></Link>)}{!(markets ?? []).some((m) => m.commitment?.creator === address) && <div className="card empty-panel"><p>No commitments yet.</p><Link to="/create">Create one</Link></div>}</div>
      <h2>Positions</h2>
      <div className="card table-panel">
      <table className="table">
        <thead>
          <tr>
            <th>Market</th>
            <th>YES</th>
            <th>NO</th>
            <th>Status</th>
            <th>Value</th>
            <th>P&amp;L</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {(positions ?? []).map((p) => (
            <tr key={p.marketId}>
              <td>
                <Link to={`/m/${encodeURIComponent(p.marketId)}`}>{p.question}</Link>
              </td>
              <td>{formatShares(p.yesQty)}</td>
              <td>{formatShares(p.noQty)}</td>
              <td>
                {p.marketStatus}
                {p.outcome ? ` · ${p.outcome}` : ""}
              </td>
              <td>{usd(p.value)}</td>
              <td className={p.pnl >= 0 ? "ok" : "err"}>{signedUsd(p.pnl)}</td>
              <td>{(p.marketStatus === "open" || p.marketStatus === "proposed") && (p.yesQty > 0 || p.noQty > 0) && <Link className="btn small" to={`/m/${encodeURIComponent(p.marketId)}?side=${p.yesQty > 0 ? "NO" : "YES"}&shares=${formatShares(Math.abs(p.yesQty - p.noQty))}&oneTap=1`}>Offset position</Link>}</td>
            </tr>
          ))}
          {!positions?.length && (
            <tr>
              <td colSpan={7} className="muted">No positions yet</td>
            </tr>
          )}
        </tbody>
      </table>
      </div>
      <h2>Orders</h2>
      <div className="card table-panel">
      <table className="table">
        <thead>
          <tr>
            <th>Market</th>
            <th>Side</th>
            <th>Limit</th>
            <th>Qty</th>
            <th>Status</th>
            <th>Paid</th>
          </tr>
        </thead>
        <tbody>
          {(orders ?? []).map((o) => (
            <tr key={o.id}>
              <td>
                <Link to={`/m/${encodeURIComponent(o.marketId)}`}>{o.question}</Link>
              </td>
              <td className={o.side === "YES" ? "yes-text" : "no-text"}>{o.side}</td>
              <td>{o.limitTick}¢</td>
              <td>{formatShares(o.qty)}</td>
              <td>{o.status}</td>
              <td>${formatUsdc(o.cost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}

export function Leaderboard() {
  const { data } = useLeaderboard();
  if (!data) return <div className="page muted">Loading…</div>;
  const rows = [...data.humans, ...data.agents].sort((a, b) => b.pnl - a.pnl);
  return (
    <div className="page">
      <div className="page-title"><span className="eyebrow">Community</span><h1>Leaderboard</h1><p>Performance across settled commitment markets.</p></div>
      <div className="versus">
        <div className="card">
          <div className="muted small">People</div>
          <div className={`big-num ${data.totals.humans.pnl >= 0 ? "ok" : "err"}`}>{signedUsd(data.totals.humans.pnl)}</div>
          <div className="muted small">{formatShares(data.totals.humans.volume)} shares traded</div>
        </div>
        <div className="card">
          <div className="muted small">Agents</div>
          <div className={`big-num ${data.totals.agents.pnl >= 0 ? "ok" : "err"}`}>{signedUsd(data.totals.agents.pnl)}</div>
          <div className="muted small">{formatShares(data.totals.agents.volume)} shares traded</div>
        </div>
      </div>
      <div className="card table-panel"><table className="table">
        <thead>
          <tr>
            <th>#</th>
            <th>Trader</th>
            <th>P&amp;L</th>
            <th>Volume</th>
            <th>Orders</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.wallet}>
              <td>{i + 1}</td>
              <td>
                {r.name}{r.isAgent ? " (agent)" : ""}
              </td>
              <td className={r.pnl >= 0 ? "ok" : "err"}>{signedUsd(r.pnl)}</td>
              <td>{formatShares(r.volume)}</td>
              <td>{r.orders}</td>
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={5} className="muted">No trades yet</td>
            </tr>
          )}
        </tbody>
      </table></div>
    </div>
  );
}

export function Agents() {
  const { data } = useAgents();
  return (
    <div className="page">
      <div className="page-title"><span className="eyebrow">Market participants</span><h1>Trading agents</h1><p>
        Agents are labelled wallets that trade through the public SDK. They use the same batch auctions and order limits as everyone else.
      </p></div>
      <div className="grid">
        {(data ?? []).map((a) => (
          <div key={a.wallet} className="card">
            <h3>{a.name}</h3>
            <p className="small">{a.description}</p>
            <div className="kv">
              <span>P&amp;L</span>
              <b className={a.pnl >= 0 ? "ok" : "err"}>{signedUsd(a.pnl)}</b>
              <span>Volume</span>
              <b>{formatShares(a.volume)} sh</b>
              <span>Wallet</span>
              <b className="mono small">{a.wallet.slice(0, 6)}…</b>
            </div>
          </div>
        ))}
        {!data?.length && <p className="muted">No agents registered yet.</p>}
      </div>
      <h2>Build your own</h2>
      <div className="card"><pre className="code">{`import { BackrClient, KeypairSigner } from "@backr/sdk";

const api = new BackrClient("https://<backr-host>");
const me = KeypairSigner.generate();
await api.faucet(me.address);
await api.registerAgent(me, "MyBot", "Quotes both sides of commitment markets");

setInterval(async () => {
  for (const m of await api.getLiveMarkets()) {
    if (!m.commitment) continue;
    const mid = m.lastPrice ?? 50;
    await api.placeOrder(me, { marketId: m.id, side: "YES", limitTick: Math.max(1, mid - 3), shares: 3 });
    await api.placeOrder(me, { marketId: m.id, side: "NO", limitTick: Math.max(1, 100 - mid - 3), shares: 3 });
  }
}, 5000);`}</pre></div>
    </div>
  );
}

export function WalletPage() {
  const { address, kind, createBurner, forgetBurner, burnerSecret } = useBackrWallet();
  const { success } = useToast();
  const { data: w } = useWalletInfo(address ?? undefined);
  const { data: cfg } = useConfig();
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  return (
    <div className="page">
      <div className="page-title"><span className="eyebrow">Your account</span><h1>Wallet</h1><p>
        Network: Solana {cfg?.cluster ?? "devnet"} ({cfg?.mode === "sim" ? "simulation ledger" : "on-chain"}) · test USDC only. The app pays
        the network fees.
      </p></div>
      {address ? (
        <section className="card kv">
          <span>{kind === "burner" ? "Browser wallet" : "External wallet"}</span>
          <b className="mono small">{address}</b>
          <span>Balance</span>
          <b>{usd(w?.usdc ?? 0)} test USDC</b>
        </section>
      ) : (
        <section className="card">
          <p>Create a devnet wallet in one tap. It comes with 100 test USDC.</p>
          <button className="btn primary" onClick={() => void createBurner()}>
            Create wallet
          </button>
        </section>
      )}
      <div className="card wallet-actions row">
        {address && (
          <button
            className="btn"
            onClick={async () => {
              try {
                await api.faucet(address);
                setMsg(null);
                success("Test USDC added.");
                void qc.invalidateQueries({ queryKey: ["wallet"] });
              } catch (e) {
                setMsg((e as Error).message);
              }
            }}
          >
            Get test USDC
          </button>
        )}
        {!inTelegram && <WalletMultiButton />}
      </div>
      {msg && <p className="small">{msg}</p>}
      {kind === "burner" && (
        <section className="card">
          <p className="small muted">
            Burner keys live in this browser{inTelegram ? " and your Telegram cloud storage" : ""}. Devnet only. Never send real funds to
            it.
          </p>
          <div className="row">
            <button className="btn small" onClick={() => setShowSecret((s) => !s)}>
              {showSecret ? "Hide" : "Export"} secret key
            </button>
            <button
              className="btn small danger"
              onClick={() => {
                if (confirm("Forget this burner wallet? Export the key first if you want to keep it.")) forgetBurner();
              }}
            >
              Forget wallet
            </button>
          </div>
          {showSecret && <pre className="code small">{burnerSecret()}</pre>}
        </section>
      )}
    </div>
  );
}

export function HowItWorks() {
  const { data: cfg } = useConfig();
  const secs = cfg?.roundSecs ?? 60;
  return (
    <div className="page prose">
      <div className="page-title"><span className="eyebrow">The process</span><h1>How Backr works</h1><p>You set a target and submit proof. A reviewer confirms the result.</p></div>
      <div className="how-grid">
      <section className="card"><span className="guidance-number">01</span><h3>Set a measurable goal</h3>
      <p>Write a goal, a numeric target, a deadline, and a rule for proof. The question builder can suggest wording when AI is configured. You approve the question before signing it with your wallet.</p>
      </section><section className="card"><span className="guidance-number">02</span><h3>Trade in {secs} second rounds</h3>
      <p>Wallets place YES or NO limit orders. Each round clears at one price. Unmatched amounts return to the wallet. A market maker can quote both sides through the same public SDK. Creators cannot buy NO on their own market.</p>
      </section><section className="card"><span className="guidance-number">03</span><h3>Report progress and submit proof</h3>
      <p>The creator posts progress and an HTTPS evidence link. The app records each report. After the deadline, AI can suggest a verdict from the submitted text. It cannot verify an external account or a link.</p>
      </section><section className="card"><span className="guidance-number">04</span><h3>Human review and disputes</h3>
      <p>A reviewer checks the proof and proposes YES, NO, or VOID. The result carries a SHA-256 hash of the evidence record. A signed dispute pauses settlement in simulation mode. The reviewer must decide within the on-chain dispute window in Solana mode.</p>
      </section><section className="card"><span className="guidance-number">05</span><h3>Payouts</h3>
      <p>Winning shares pay $1 less a {((cfg?.feeBps ?? 200) / 100).toFixed(0)}% fee after the {cfg?.disputeSecs ?? 120} second dispute window. Voided markets refund positions. In simulation mode, a creator stake returns on YES or VOID and goes to NO holders on NO.</p>
      </section></div>
      <p className="muted small">Devnet and test USDC only. Creator stake escrow, external proof integrations, and fiat payments are not part of the on-chain program yet.</p>
    </div>
  );
}
