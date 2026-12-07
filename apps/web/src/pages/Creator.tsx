import { useParams } from "react-router-dom";
import { useCreatorProfile } from "../api";
import { MarketCard } from "../components/ui";

export function CreatorPage() {
  const wallet = useParams().wallet ?? "";
  const { data, error } = useCreatorProfile(wallet);
  if (error) return <div className="page err">{(error as Error).message}</div>;
  if (!data) return <div className="page muted">Loading creator profile...</div>;
  return <div className="page"><div className="page-title"><span className="eyebrow">Creator profile</span><h1 className="mono creator-wallet">{wallet.slice(0, 8)}...{wallet.slice(-8)}</h1><p>Completion rate counts finalized YES results. Open and voided markets do not count.</p></div><section className="account-overview"><div className="overview-cell"><span>Commitments created</span><strong>{data.created}</strong></div><div className="overview-cell"><span>Settled</span><strong>{data.settled}</strong></div><div className="overview-cell"><span>Completed</span><strong>{data.completed}</strong></div><div className="overview-cell"><span>Completion rate</span><strong>{data.completionRate == null ? "New" : `${Math.round(data.completionRate * 100)}%`}</strong></div></section><h2>Commitment history</h2><div className="market-grid">{data.markets.map((m) => <MarketCard key={m.id} m={m} />)}</div>{data.markets.length === 0 && <p className="muted">This wallet has not created a commitment.</p>}</div>;
}
