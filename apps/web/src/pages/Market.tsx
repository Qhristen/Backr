import { Link, useParams, useSearchParams } from "react-router-dom";
import { type SideName, displayPrices, formatShares, formatUsdc } from "@backr/sdk";
import { useConfig, useMarket, useOrders, useRounds } from "../api";
import { BookDepth, PriceChart } from "../components/charts";
import { OrderForm } from "../components/OrderForm";
import { CommitmentDetails } from "../components/CommitmentDetails";
import { ActivityFeed, Countdown, StatusPill } from "../components/ui";
import { useBackrWallet } from "../wallet";

export function MarketPage() {
  const id = decodeURIComponent(useParams().id ?? "");
  const [sp, setSearchParams] = useSearchParams();
  const { data: m, error } = useMarket(id);
  const { data: rounds } = useRounds(id);
  const { data: cfg } = useConfig();
  const { address } = useBackrWallet();
  const { data: myOrders } = useOrders(address ?? undefined, id);
  if (error) return <div className="page err">{(error as Error).message}</div>;
  if (!m) return <div className="page muted">Loading…</div>;
  const p = displayPrices(m);
  const requestedSide = sp.get("side");
  const side: SideName | undefined = requestedSide === "YES" || requestedSide === "NO" ? requestedSide : undefined;
  const tradable = m.status === "open" || m.status === "proposed";
  function selectSide(nextSide: SideName, reveal = false) {
    const next = new URLSearchParams(sp);
    next.set("side", nextSide);
    setSearchParams(next);
    if (reveal) requestAnimationFrame(() => document.getElementById("order-ticket")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  return (
    <div className="page">
      <section className="card market-hero">
        <div className="row between">
          <nav className="breadcrumb" aria-label="Breadcrumb"><Link to="/markets">Markets</Link> / {m.commitment?.category ?? "Commitment"}</nav>
          <span className="muted small">{m.window}</span>
        </div>
        <h1 className="question">{m.question}</h1>
        <StatusPill status={m.status} outcome={m.outcome} />
        <div className="prices big">
          {tradable ? <>
            <button type="button" className={`price yes ${(!side || side === "YES") ? "selected" : ""}`} aria-pressed={!side || side === "YES"} onClick={() => selectSide("YES", true)}>YES {p.yes}¢</button>
            <button type="button" className={`price no ${side === "NO" ? "selected" : ""}`} aria-pressed={side === "NO"} onClick={() => selectSide("NO", true)}>NO {p.no}¢</button>
          </> : <><span className="price yes">YES {p.yes}¢</span><span className="price no">NO {p.no}¢</span></>}
        </div>
        <div className="kv">
          <span>Opening reference</span>
          <b>{m.fairTick}¢</b>
          <span>Last clearing</span>
          <b>{m.lastPrice == null ? "—" : `${m.lastPrice}¢`}</b>
          <span>Round {m.currentRound + 1} closes in</span>
          <b>{m.status === "open" || m.status === "proposed" ? <Countdown to={m.roundEndsAt} /> : "—"}</b>
          <span>Matched so far</span>
          <b>{formatShares(m.matchedVolume)} shares</b>
        </div>
        {m.commentary && <p className="commentary">{m.commentary}</p>}
        {m.resolutionReason && m.status !== "open" && m.status !== "proposed" && (
          <p className="muted">
            {m.status === "finalized" ? "Settled" : m.status === "result_proposed" ? "Proposed" : "Note"}: {m.resolutionReason}
            {m.finalizeAt && m.status === "result_proposed" && (
              <>
                {" "}· finalizes in <Countdown to={m.finalizeAt} />
              </>
            )}
          </p>
        )}
        {m.evidenceHash && <p className="muted small mono">evidence sha256 {m.evidenceHash.slice(0, 24)}…</p>}
        {m.address && (
          <p className="muted small">
            On-chain market{" "}
            <a href={`https://explorer.solana.com/address/${m.address}?cluster=${cfg?.cluster ?? "devnet"}`} target="_blank" rel="noreferrer" className="mono">
              {m.address.slice(0, 8)}…
            </a>
            {!m.onchain && " (created with the first order)"}
          </p>
        )}
      </section>

      <div className="market-trading-layout">
        <section className="card market-chart-card"><PriceChart rounds={rounds ?? []} fairTick={m.fairTick} /></section>
        <div className="market-trade-panel"><OrderForm key={`${m.id}:${sp.get("shares") ?? ""}`} market={m} initialSide={side} initialShares={Number(sp.get("shares")) || undefined} oneTap={sp.get("oneTap") === "1"} onSideChange={selectSide} /></div>
      </div>

      {m.commitment && <CommitmentDetails market={m} />}

      {myOrders && myOrders.length > 0 && (
        <section className="card market-table-card">
          <h3>Your orders</h3>
          <table className="table">
            <thead>
              <tr>
                <th>Round</th>
                <th>Side</th>
                <th>Limit</th>
                <th>Qty</th>
                <th>Status</th>
                <th>Filled</th>
                <th>Refund</th>
              </tr>
            </thead>
            <tbody>
              {myOrders.map((o) => (
                <tr key={o.id}>
                  <td>{o.round + 1}</td>
                  <td className={o.side === "YES" ? "yes-text" : "no-text"}>{o.side}</td>
                  <td>{o.limitTick}¢</td>
                  <td>{formatShares(o.qty)}</td>
                  <td>{o.status}</td>
                  <td>{formatShares(o.fill)}</td>
                  <td>${formatUsdc(o.refund)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="card">
        <BookDepth yes={m.book.yes} no={m.book.no} lastPrice={m.lastPrice} />
      </section>
      <section className="card market-table-card">
        <h3>Rounds</h3>
        <table className="table">
          <thead>
            <tr>
              <th>Round</th>
              <th>Result</th>
              <th>Price</th>
              <th>Matched</th>
              <th>Orders</th>
            </tr>
          </thead>
          <tbody>
            {(rounds ?? []).map((r) => (
              <tr key={r.round}>
                <td>{r.round + 1}</td>
                <td>{r.status === "voided" ? <span title={r.reason ?? ""}>voided{r.reason ? ` — ${r.reason}` : ""}</span> : r.volume > 0 ? "cleared" : "no match"}</td>
                <td>{r.volume > 0 ? `${r.price}¢` : "—"}</td>
                <td>{formatShares(r.volume)}</td>
                <td>{r.orders}</td>
              </tr>
            ))}
            {!rounds?.length && (
              <tr>
                <td colSpan={5} className="muted">No rounds yet</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      <section className="card">
        <h3>Rules</h3>
        <p className="small">{m.rules}</p>
        <p className="muted small">
          Orders are collected for {cfg?.roundSecs ?? 60} seconds and matched at one price per round. Unmatched amounts are refunded. Winning shares pay $1 minus a {((cfg?.feeBps ?? 200) / 100).toFixed(0)}% fee after the dispute window. A reviewer checks the creator's proof before proposing a result. If proof cannot be checked, the market can be voided.
        </p>
      </section>

      <section>
        <h2>Activity</h2>
        <ActivityFeed marketId={m.id} />
      </section>
    </div>
  );
}
