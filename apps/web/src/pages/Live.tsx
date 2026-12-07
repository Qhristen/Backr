import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { displayPrices, formatShares, formatUsdc, type CommitmentCategory, type MarketDto } from "@backr/sdk";
import { useAllMarkets, usePositions, useRounds, useWalletInfo } from "../api";
import { PriceChart } from "../components/charts";
import { MarketCard, signedUsd, StatusPill, usd } from "../components/ui";
import { useBackrWallet } from "../wallet";

const categories: Array<CommitmentCategory | "All categories"> = ["All categories", "Fitness", "Learning", "Building", "Gaming", "Creative", "Other"];
const starters = [
  { category: "Gaming", goal: "Beat the final boss of my current game", target: "AI video check", code: "gaming", prompt: "I'll beat the final boss of the game I'm playing by Sunday, on video" },
  { category: "Building", goal: "Place top 6 in a hackathon", target: "AI results-page check", code: "building", prompt: "I'm going to place top 6 in the Solana perps and prediction markets hackathon" },
  { category: "Fitness", goal: "Complete 10 training runs this month", target: "Strava or video", code: "fitness", prompt: "I'll complete 10 training runs this month" },
];

function FeaturedMarket({ market }: { market: MarketDto }) {
  const { data: rounds } = useRounds(market.id);
  const prices = displayPrices(market);
  const commitment = market.commitment!;
  return <section className="featured-market card">
    <div className="featured-market-copy">
      <div className="row between"><span className={`category-tag category-${commitment.category.toLowerCase()}`}>{commitment.category}</span><StatusPill status={market.status} outcome={market.outcome} /></div>
      <p className="eyebrow">Featured market</p>
      <h2>{market.question}</h2>
      <p className="muted small">Deadline {new Date(market.closeAt).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" })} · Target {commitment.target} {commitment.unit}</p>
      <div className="featured-progress"><div className="row between small"><span>Progress reported</span><b>{commitment.progress} / {commitment.target} {commitment.unit}</b></div><div className="progress-track"><span style={{ width: `${Math.min(100, (commitment.progress / commitment.target) * 100)}%` }} /></div></div>
      <div className="featured-prices"><span>YES <b>{prices.yes}¢</b></span><span>NO <b>{prices.no}¢</b></span><small>{formatShares(market.matchedVolume)} shares traded</small></div>
      <Link className="btn primary" to={`/m/${encodeURIComponent(market.id)}`}>View market</Link>
    </div>
    <div className="featured-market-chart"><PriceChart rounds={rounds ?? []} fairTick={market.fairTick} /></div>
  </section>;
}

export function Live() {
  const [searchParams] = useSearchParams();
  const { address } = useBackrWallet();
  const { data: markets, isLoading, error } = useAllMarkets();
  const { data: positions } = usePositions(address ?? undefined);
  const { data: wallet } = useWalletInfo(address ?? undefined);
  const [category, setCategory] = useState<(typeof categories)[number]>("All categories");
  const [status, setStatus] = useState("Open");
  const [sort, setSort] = useState("Newest");
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    const nextCategory = searchParams.get("category");
    setCategory(categories.includes(nextCategory as CommitmentCategory) ? nextCategory as CommitmentCategory : "All categories");
    setQuery(searchParams.get("q") ?? "");
  }, [searchParams]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = (markets ?? []).filter((m) => {
      if (!m.commitment) return false;
      if (category !== "All categories" && m.commitment.category !== category) return false;
      if (status === "Open" && m.status !== "open" && m.status !== "proposed") return false;
      if (status === "Review" && m.status !== "closed" && m.status !== "result_proposed") return false;
      if (status === "Resolved" && m.status !== "finalized" && m.status !== "voided" && m.status !== "expired") return false;
      return !q || `${m.question} ${m.commitment.goal} ${m.commitment.category}`.toLowerCase().includes(q);
    });
    return rows.sort((a, b) => sort === "Volume" ? b.matchedVolume - a.matchedVolume : sort === "Deadline" ? a.closeAt - b.closeAt : b.createdAt - a.createdAt);
  }, [markets, category, status, sort, query]);
  const positionValue = (positions ?? []).reduce((sum, p) => sum + p.value, 0);
  const pnl = (positions ?? []).reduce((sum, p) => sum + p.pnl, 0);
  const balance = wallet?.usdc ?? 0;
  const heldStakes = (markets ?? []).filter((m) => m.commitment?.creator === address && !["finalized", "voided", "expired"].includes(m.status)).reduce((sum, m) => sum + (m.commitment?.stake ?? 0), 0);
  const featured = !query && category === "All categories" && status === "Open" ? filtered[0] : null;

  return (
    <div className="page market-feed-page">
      <section className="market-intro">
        <div>
          <span className="eyebrow">Commitment markets</span>
          <h1>Commit to a goal. Trade on the result.</h1>
          <p>Set a target and deadline, then report your progress. Others can trade on the outcome.</p>
        </div>
        {/* <Link className="btn primary" to="/create">Create commitment</Link> */}
      </section>

      {/* <section className="account-overview" aria-label="Account summary">
        <div className="overview-cell"><span>Total account value</span><strong>{usd(balance + positionValue + heldStakes)}</strong></div>
        <div className="overview-cell"><span>Test USDC</span><strong>{formatUsdc(balance)}</strong><small>Solana devnet</small></div>
        <div className="overview-cell"><span>Positions</span><strong>{usd(positionValue)}</strong><small className={pnl >= 0 ? "ok" : "err"}>{signedUsd(pnl)} P&amp;L</small></div>
        <div className="overview-cell"><span>Available funds</span><strong>{usd(balance)}</strong>{!address && <Link to="/wallet">Connect wallet</Link>}</div>
      </section> */}

      {featured && <FeaturedMarket market={featured} />}

      <div className="feed-heading"><div><h2>Browse markets</h2><p className="muted small">Trade in timed batch auctions with test USDC.</p></div><span className="muted small">{filtered.length} {filtered.length === 1 ? "market" : "markets"}</span></div>
      <div className="market-filters">
        <label><span className="sr-only">Category</span><select value={category} onChange={(e) => setCategory(e.target.value as typeof category)}>{categories.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label><span className="sr-only">Sort markets</span><select value={sort} onChange={(e) => setSort(e.target.value)}><option>Newest</option><option>Volume</option><option>Deadline</option></select></label>
        <label><span className="sr-only">Market status</span><select value={status} onChange={(e) => setStatus(e.target.value)}><option>Open</option><option>Review</option><option>Resolved</option><option>All statuses</option></select></label>
        <label className="market-search"><span className="sr-only">Search markets</span><input placeholder="Search commitments" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
      </div>
      {error && <p className="err">{(error as Error).message}</p>}
      {isLoading && <p className="muted">Loading markets...</p>}
      {!isLoading && filtered.length === 0 && (!markets?.some((m) => m.commitment) && !query && category === "All categories" && status === "Open" ? <div className="starter-section"><div className="feed-heading"><div><h2>Start with a clear goal</h2><p className="muted small">Pick one to see how the agent turns a sentence into a market. They are not live markets.</p></div></div><div className="market-grid">{starters.map((item) => <Link className="starter-tile" key={item.code} to={`/create?template=${item.code}&prompt=${encodeURIComponent(item.prompt)}`}><span className={`category-tag category-${item.category.toLowerCase()}`}>{item.category}</span><h3>{item.goal}</h3><p>{item.target}</p><span className="starter-link">Use this example</span></Link>)}</div></div> : <div className="feed-empty"><h3>No commitments match these filters.</h3><p>Try a different filter or create a measurable goal.</p><Link className="btn primary" to="/create">Create commitment</Link></div>)}
      <div className="market-grid">{filtered.slice(0, showAll ? undefined : 9).map((m) => <MarketCard key={m.id} m={m} />)}</div>
      {filtered.length > 9 && !showAll && <div className="load-more"><button className="btn primary" onClick={() => setShowAll(true)}>See all markets</button></div>}
    </div>
  );
}
