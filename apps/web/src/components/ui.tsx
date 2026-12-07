import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { type ActivityDto, type MarketDto, displayPrices, formatShares, formatUsdc } from "@backr/sdk";
import { useActivity, useWalletInfo } from "../api";
import { useBackrWallet } from "../wallet";

const VERIFY_TAG: Record<string, string> = { video: "🎥 AI video check", webpage: "🌐 AI results check", strava: "Strava" };

export function useNow(ms = 500) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function Countdown({ to }: { to: number | null }) {
  const now = useNow();
  if (to == null) return <span className="muted">starts with the first order</span>;
  const s = Math.max(0, Math.ceil((to - now) / 1000));
  if (s === 0) return <span className="pill warn">clearing…</span>;
  return (
    <span className="mono">
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}
    </span>
  );
}

const STATUS_LABEL: Record<MarketDto["status"], string> = {
  proposed: "Open",
  open: "Live",
  closed: "Closed",
  result_proposed: "Result proposed",
  finalized: "Settled",
  voided: "Voided",
  expired: "Expired",
};

export function StatusPill({ status, outcome }: { status: MarketDto["status"]; outcome?: string | null }) {
  const cls = status === "open" || status === "proposed" ? "live" : status === "voided" || status === "expired" ? "muted" : "done";
  return (
    <span className={`pill ${cls}`}>
      {status === "open" && <i className="dot-live" />}
      {STATUS_LABEL[status]}
      {outcome && (status === "finalized" || status === "result_proposed") ? ` · ${outcome}` : ""}
    </span>
  );
}

export function MarketCard({ m }: { m: MarketDto }) {
  const p = displayPrices(m);
  if (m.commitment) {
    const c = m.commitment;
    const progress = Math.min(100, Math.max(0, c.target ? (c.progress / c.target) * 100 : 0));
    return (
      <Link to={`/m/${encodeURIComponent(m.id)}`} className="market-tile">
        <div className="tile-top"><span className="row tile-tags"><span className={`category-tag category-${c.category.toLowerCase()}`}>{c.category}</span>{c.evidenceSource !== "manual" && <span className="verify-tag" title="How the result is checked">{VERIFY_TAG[c.evidenceSource] ?? c.evidenceSource}</span>}</span><StatusPill status={m.status} outcome={m.outcome} /></div>
        <h3>{m.question}</h3>
        <p className="tile-creator">By {c.creator.slice(0, 4)}...{c.creator.slice(-4)} <span>·</span> Due {new Date(m.closeAt).toLocaleDateString([], { month: "short", day: "numeric" })}</p>
        <div className="tile-progress"><div className="row between small"><span>Progress</span><b>{c.progress} / {c.target} {c.unit}</b></div><div className="progress-track"><span style={{ width: `${progress}%` }} /></div></div>
        <div className="tile-prices"><div className="tile-price yes"><span>Yes</span><b>{p.yes}¢</b></div><div className="tile-price no"><span>No</span><b>{p.no}¢</b></div></div>
        <div className="tile-bottom"><span>{formatShares(m.matchedVolume)} shares traded</span><span>{c.stake > 0 ? `${usd(c.stake)} creator stake` : "Test USDC"}</span></div>
      </Link>
    );
  }
  return null;
}

export function ActivityFeed({ marketNonce, marketId, limit = 25 }: { marketNonce?: number; marketId?: string; limit?: number }) {
  const { data } = useActivity({ marketNonce, marketId, limit });
  if (!data?.length) return <p className="muted small">No activity yet.</p>;
  return (
    <ul className="feed">
      {data.map((a: ActivityDto) => (
        <li key={a.id} className={`feed-${a.kind}${a.isAgent ? " agent" : ""}`}>
          <span className="muted small mono">{new Date(a.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span> {a.text}
        </li>
      ))}
    </ul>
  );
}

export function WalletChip() {
  const { address, kind } = useBackrWallet();
  const { data } = useWalletInfo(address ?? undefined);
  if (!address) return <Link to="/wallet" className="wallet-chip">Connect wallet</Link>;
  return (
    <Link to="/wallet" className="wallet-chip">
      <span className="wallet-balance">${formatUsdc(data?.usdc ?? 0)}</span><span className="wallet-address">{kind === "burner" ? "Browser" : "Wallet"} {address.slice(0, 4)}…{address.slice(-4)}</span>
    </Link>
  );
}

export function usd(base: number) {
  return `${base < 0 ? "−" : ""}$${formatUsdc(Math.abs(base))}`;
}
export function signedUsd(base: number) {
  return `${base >= 0 ? "+" : "−"}$${formatUsdc(Math.abs(base))}`;
}
