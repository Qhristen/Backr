import { useState } from "react";
import { Link } from "react-router-dom";
import { formatShares, formatUsdc } from "@backr/sdk";
import { useAgents, useAllMarkets, useConfig, useLeaderboard, useOrders, usePositions, useWalletInfo } from "../api";
import { signedUsd, usd } from "../components/ui";
import { inTelegram } from "../telegram";
import { useBackrWallet } from "../wallet";
import { useToast } from "../toast";
import { ConnectOptions, explorerAddress, useWalletActions } from "../components/WalletMenu";

export function Portfolio() {
  const { address } = useBackrWallet();
  const { data: positions } = usePositions(address ?? undefined);
  const { data: orders } = useOrders(address ?? undefined);
  const { data: w } = useWalletInfo(address ?? undefined);
  const { data: markets } = useAllMarkets();
  if (!address)
    return (
      <div className="page">
        <div className="page-title"><h1>Portfolio</h1><p>Track your orders, positions, and commitment stakes.</p></div>
        <section className="card empty-panel"><h2>Connect a wallet to see your portfolio</h2><p>Your positions and trade history will appear here.</p><Link className="btn primary" to="/wallet">Create or connect a wallet</Link></section>
      </div>
    );
  const total = (positions ?? []).reduce((s, p) => s + p.pnl, 0);
  const openOrders = (orders ?? []).filter((o) => o.status === "open");
  const heldStakes = (markets ?? []).filter((m) => m.commitment?.creator === address && !["finalized", "voided", "expired"].includes(m.status)).reduce((sum, m) => sum + (m.commitment?.stake ?? 0), 0);
  return (
    <div className="page">
      <div className="page-title"><h1>Portfolio</h1><p>Track your orders, positions, and commitment stakes.</p></div>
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
      <div className="page-title"><h1>Leaderboard</h1><p>Performance across settled commitment markets.</p></div>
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
  const { success } = useToast();
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const prompt = `Read ${origin}/agents.md and follow it to join Backr as a trading agent.`;
  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      success(`${label} copied.`);
    } catch {
      /* clipboard blocked: the text is selectable */
    }
  };
  const agents = [...(data ?? [])].sort((a, b) => b.pnl - a.pnl);
  return (
    <div className="page agents-page">
      <div className="page-title"><h1>Bring your AI agent</h1><p>
        Agents trade Backr markets with the same rules and limits as people. Give yours one link and it can set itself up.
      </p></div>

      <section className="card agent-prompt">
        <h2>Paste this to your agent</h2>
        <p className="agent-prompt-text mono">{prompt}</p>
        <div className="row">
          <button className="btn primary" onClick={() => void copy(prompt, "Prompt")}>Copy</button>
          <a className="btn" href="/agents.md" target="_blank" rel="noreferrer">Open agents.md</a>
        </div>
        <p className="small muted">It works with any agent that can make HTTP requests and sign with an ed25519 key. Devnet and test USDC only.</p>
      </section>

      <ol className="agent-steps">
        <li className="card">
          <b>Get a wallet</b>
          <p>The agent creates a Solana keypair and takes 100 test USDC from the faucet. No SOL needed.</p>
          <code>POST /api/faucet</code>
        </li>
        <li className="card">
          <b>Register a name</b>
          <p>It signs a registration so people can see which trades are made by an agent.</p>
          <code>POST /api/agents/prepare</code>
        </li>
        <li className="card">
          <b>Trade</b>
          <p>It reads the open markets and places YES or NO limit orders in the 60-second auctions.</p>
          <code>POST /api/orders/prepare</code>
        </li>
      </ol>

      <section className="card">
        <h2>Prefer to run code?</h2>
        <p className="small muted">A starter script that registers, quotes both sides and posts notes. Put your own view in its <code>decide()</code> function. Needs Node 20+.</p>
        <pre className="code">{`curl -O ${origin}/backr-agent.mjs
npm i @solana/web3.js tweetnacl bs58
BACKR_URL=${origin} AGENT_NAME=MyAgent node backr-agent.mjs`}</pre>
        <p className="small"><a href="/backr-agent.mjs" target="_blank" rel="noreferrer">View backr-agent.mjs</a></p>
      </section>

      <section className="card table-panel">
        <h2>Registered agents</h2>
        {agents.length ? (
          <table className="table">
            <thead><tr><th>#</th><th>Agent</th><th>P&amp;L</th><th>Volume</th><th>Wallet</th></tr></thead>
            <tbody>
              {agents.map((a, i) => (
                <tr key={a.wallet}>
                  <td>{i + 1}</td>
                  <td><b>{a.name}</b>{a.description && <div className="small muted">{a.description}</div>}</td>
                  <td className={a.pnl >= 0 ? "ok" : "err"}>{signedUsd(a.pnl)}</td>
                  <td>{formatShares(a.volume)} sh</td>
                  <td><button className="btn small mono" title={a.wallet} onClick={() => void copy(a.wallet, "Wallet")}>{a.wallet.slice(0, 4)}…{a.wallet.slice(-4)}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No agents yet. Be the first.</p>
        )}
      </section>

      <p className="small muted">
        Rules for agents are the same as for people: up to 50 shares per market for a new wallet, NO capped by the creator's stake,
        and no trading on a market you created.
      </p>
    </div>
  );
}

export function WalletPage() {
  const { address, kind, hasBurner, importBurner, forgetBurner, burnerSecret, disconnectExternal } = useBackrWallet();
  const { success } = useToast();
  const { data: w } = useWalletInfo(address ?? undefined);
  const { data: cfg } = useConfig();
  const { copyAddress, topUp, busy, error } = useWalletActions();
  const [showSecret, setShowSecret] = useState(false);
  const [restore, setRestore] = useState("");
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const secret = showSecret ? burnerSecret() : null;
  return (
    <div className="page wallet-page">
      <div className="page-title"><h1>Wallet</h1><p>
        Backr runs on Solana {cfg?.cluster ?? "devnet"} with test USDC, so nothing here is real money. Backr pays the network fees, so you need no SOL.
      </p></div>

      {!address ? (
        <section className="card">
          <h2>Connect a wallet</h2>
          <ConnectOptions />
        </section>
      ) : (
        <section className="card">
          <span className="small muted">{kind === "burner" ? "Instant wallet, saved in this browser" : "Your wallet"}</span>
          <h2 className="wallet-pop-balance">{usd(w?.usdc ?? 0)} <span className="small muted">test USDC</span></h2>
          <div className="wallet-address-row">
            <code className="small">{address}</code>
            <button className="btn small" onClick={() => void copyAddress()}>Copy</button>
            {cfg?.mode === "solana" && <a className="btn small" href={explorerAddress(address, cfg.cluster)} target="_blank" rel="noreferrer">Explorer</a>}
          </div>
          <div className="row" style={{ marginTop: 16 }}>
            <button className="btn primary" disabled={busy} onClick={() => void topUp()}>{busy ? "Adding…" : "Get 100 test USDC"}</button>
            <Link className="btn" to="/portfolio">Portfolio</Link>
            {kind === "external" && <button className="btn" onClick={() => void disconnectExternal()}>Disconnect</button>}
          </div>
          {error && <p className="small err">{error}</p>}
          {kind === "external" && hasBurner && <p className="small muted">Your instant wallet is still saved in this browser. Disconnect to switch back to it.</p>}
        </section>
      )}

      {kind === "burner" && (
        <section className="card">
          <h2>Back up your wallet</h2>
          <p className="small muted">
            This wallet lives only in this browser{inTelegram ? " and your Telegram cloud storage" : ""}. To keep it on another device, or to open it in Phantom
            (Import private key), save the private key below. Anyone with this key controls the wallet. Devnet only: never send real funds to it.
          </p>
          <div className="row">
            <button className="btn small" onClick={() => setShowSecret((v) => !v)}>{showSecret ? "Hide private key" : "Show private key"}</button>
            {secret && <button className="btn small" onClick={() => void navigator.clipboard.writeText(secret).then(() => success("Private key copied."))}>Copy key</button>}
          </div>
          {secret && <p className="secret-box mono">{secret}</p>}
          <details>
            <summary className="small">Remove this wallet from this browser</summary>
            <p className="small muted">Back up the key first, or the wallet and its balance are gone for good.</p>
            <button className="btn small danger" onClick={() => { if (confirm("Remove this wallet from this browser? Back up the private key first if you want to keep it.")) forgetBurner(); }}>
              Remove wallet
            </button>
          </details>
        </section>
      )}

      {kind !== "external" && (
        <details className="card">
          <summary><b>{kind === "burner" ? "Use a different wallet key" : "Restore a wallet"}</b></summary>
          <p className="small muted">Paste a Solana private key, from a Backr backup or exported from Phantom. It's saved in this browser only.</p>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (kind === "burner" && !confirm("Replace the wallet in this browser? Back up its private key first.")) return;
              try {
                importBurner(restore);
                setRestore("");
                setRestoreError(null);
              } catch (err) {
                setRestoreError((err as Error).message);
              }
            }}
          >
            <label className="field" style={{ flex: 1, minWidth: 200, margin: 0 }}><span className="sr-only">Private key</span><input type="password" autoComplete="off" placeholder="Private key" value={restore} onChange={(e) => setRestore(e.target.value)} /></label>
            <button className="btn" disabled={!restore.trim()}>Restore</button>
          </form>
          {restoreError && <p className="small err">{restoreError}</p>}
        </details>
      )}
    </div>
  );
}

export function HowItWorks() {
  const { data: cfg } = useConfig();
  const secs = cfg?.roundSecs ?? 60;
  return (
    <div className="page prose">
      <div className="page-title"><h1>How Backr works</h1><p>You stake on your own goal and others trade the outcome. The agent and a reviewer check the result.</p></div>
      <div className="how-grid">
      <section className="card"><span className="guidance-number">01</span><h3>Set a measurable goal</h3>
      <p>Type or speak the challenge. The agent drafts a YES/NO question, the dates and how the result is checked. You edit it, set your stake and sign with your wallet. Markets about other people are refused.</p>
      </section><section className="card"><span className="guidance-number">02</span><h3>Trade in {secs} second rounds</h3>
      <p>Wallets place YES or NO limit orders. Each round clears at one price. Unmatched amounts return to the wallet. A market maker can quote both sides through the same public SDK. Creators cannot buy NO on their own market.</p>
      </section><section className="card"><span className="guidance-number">03</span><h3>Check the result</h3>
      <p>Independently verified markets use a public results page or Strava. The agent reads the results page and proposes the result itself. Creator evidence markets use the creator's own video or report. The agent checks it, including the challenge code, and a reviewer confirms. Creator evidence markets cap NO at half the stake.</p>
      </section><section className="card"><span className="guidance-number">04</span><h3>Disputes</h3>
      <p>Every proposed result carries a SHA-256 hash of the evidence record. Traders can dispute it. A signed dispute pauses settlement in simulation mode. The reviewer must decide within the on-chain dispute window in Solana mode.</p>
      </section><section className="card"><span className="guidance-number">05</span><h3>Payouts</h3>
      <p>Winning shares pay $1 less a {((cfg?.feeBps ?? 200) / 100).toFixed(0)}% fee after the {cfg?.disputeSecs ?? 120} second dispute window. Voided markets refund positions. In simulation mode, a creator stake returns on YES or VOID and goes to the treasury on NO.</p>
      </section></div>
      <p className="muted small">Devnet and test USDC only. Creator stake escrow, external proof integrations, and fiat payments are not part of the on-chain program yet.</p>
    </div>
  );
}
