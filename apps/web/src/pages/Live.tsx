import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { displayPrices, formatShares, type CommitmentCategory, type MarketDto } from "@backr/sdk";
import { useAllMarkets, useRounds } from "../api";
import { PriceChart } from "../components/charts";
import { MarketCard, StatusPill } from "../components/ui";

const categories: Array<CommitmentCategory | "All categories"> = ["All categories", "Fitness", "Learning", "Building", "Gaming", "Creative", "Other"];
const starters = [
  { category: "Gaming", goal: "Beat the final boss of my current game", target: "Checked from your video", code: "gaming", prompt: "I'll beat the final boss of the game I'm playing by Sunday, on video" },
  { category: "Building", goal: "Place top 6 in a hackathon", target: "Checked on the results page", code: "building", prompt: "I'm going to place top 6 in the Solana perps and prediction markets hackathon" },
  { category: "Fitness", goal: "Complete 10 training runs this month", target: "Checked on Strava or video", code: "fitness", prompt: "I'll complete 10 training runs this month" },
];

function FeaturedMarket({ market }: { market: MarketDto }) {
  const { data: rounds } = useRounds(market.id);
  const prices = displayPrices(market);
  const commitment = market.commitment!;
  return <section className="featured-market card">
    <div className="featured-market-copy">
      <div className="row between"><span className={`category-tag category-${commitment.category.toLowerCase()}`}>{commitment.category}</span><StatusPill status={market.status} outcome={market.outcome} /></div>
      <h2>{market.question}</h2>
      <p className="muted small">Closes {new Date(market.closeAt).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" })}</p>
      <div className="featured-progress"><div className="row between small"><span>Progress reported</span><b>{commitment.progress} / {commitment.target} {commitment.unit}</b></div><div className="progress-track"><span style={{ width: `${Math.min(100, (commitment.progress / commitment.target) * 100)}%` }} /></div></div>
      <div className="featured-prices"><span>YES <b>{prices.yes}¢</b></span><span>NO <b>{prices.no}¢</b></span><small>{formatShares(market.matchedVolume)} shares traded</small></div>
      <Link className="btn primary" to={`/m/${encodeURIComponent(market.id)}`}>View market</Link>
    </div>
    <div className="featured-market-chart"><PriceChart rounds={rounds ?? []} fairTick={market.fairTick} /></div>
  </section>;
}

export function Live() {
  const [searchParams] = useSearchParams();
  const { data: markets, isLoading, error } = useAllMarkets();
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
  const featured = !query && category === "All categories" && status === "Open" ? filtered[0] : null;

  return (
    <div className="page market-feed-page">
      <section className="market-intro">
        <h1>Commit to a goal. Trade on the result.</h1>
        <p>Set a target and deadline, then report your progress. Others can trade on the outcome.</p>
      </section>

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
      {!isLoading && filtered.length === 0 && (!markets?.some((m) => m.commitment) && !query && category === "All categories" && status === "Open" ? <div className="starter-section"><div className="feed-heading"><div><h2>Start with a clear goal</h2><p className="muted small">Examples, not live markets.</p></div></div><div className="market-grid">{starters.map((item) => <Link className="starter-tile" key={item.code} to={`/create?template=${item.code}&prompt=${encodeURIComponent(item.prompt)}`}><span className={`category-tag category-${item.category.toLowerCase()}`}>{item.category}</span><h3>{item.goal}</h3><p>{item.target}</p><span className="starter-link">Use this example</span></Link>)}</div></div> : <div className="feed-empty"><h3>No commitments match these filters.</h3><p>Try a different filter or create a measurable goal.</p><Link className="btn primary" to="/create">Create commitment</Link></div>)}
      <div className="market-grid">{filtered.slice(0, showAll ? undefined : 9).map((m) => <MarketCard key={m.id} m={m} />)}</div>
      {filtered.length > 9 && !showAll && <div className="load-more"><button className="btn primary" onClick={() => setShowAll(true)}>See all markets</button></div>}
    </div>
  );
}
