import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { type SideName } from "@backr/sdk";
import { api, useAllMarkets, useCommitmentProofs } from "../api";
import { useToast } from "../toast";

export function ReviewQueue() {
  const qc = useQueryClient();
  const { success } = useToast();
  const { data: markets } = useAllMarkets();
  const queue = (markets ?? []).filter((m) => m.commitment && (m.status === "closed" || (m.status === "result_proposed" && m.commitment.reviewStatus === "disputed")));
  const [id, setId] = useState("");
  const selected = queue.find((m) => m.id === id) ?? queue[0];
  const { data: proofs } = useCommitmentProofs(selected?.id ?? "");
  const [token, setToken] = useState("");
  const [outcome, setOutcome] = useState<SideName | "VOID">("YES");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [stravaEvidence, setStravaEvidence] = useState<{ marketId: string; syncedAt: number; activities: { id: number; startDate: string; distanceMeters: number }[] } | null>(null);

  async function loadStravaEvidence() {
    if (!selected) return;
    setBusy(true); setMessage("");
    try {
      const res = await fetch(`${api.baseUrl}/api/admin/commitments/${encodeURIComponent(selected.id)}/strava-evidence`, { method: "POST", headers: { "x-admin-token": token } });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message ?? `HTTP ${res.status}`);
      setStravaEvidence({ marketId: selected.id, syncedAt: body.syncedAt, activities: body.activities });
      success("Strava evidence refreshed.");
      void qc.invalidateQueries({ queryKey: ["markets"] });
      void qc.invalidateQueries({ queryKey: ["market", selected.id] });
    } catch (e) { setMessage((e as Error).message); }
    finally { setBusy(false); }
  }

  async function submit() {
    if (!selected) return;
    setBusy(true); setMessage("");
    try {
      const res = await fetch(`${api.baseUrl}/api/admin/commitments/${encodeURIComponent(selected.id)}/review`, {
        method: "POST", headers: { "content-type": "application/json", "x-admin-token": token }, body: JSON.stringify({ outcome, reason }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message ?? `HTTP ${res.status}`);
      setReason(""); success("Reviewed result proposed.");
      void qc.invalidateQueries({ queryKey: ["markets"] });
      void qc.invalidateQueries({ queryKey: ["market", selected.id] });
    } catch (e) { setMessage((e as Error).message); }
    finally { setBusy(false); }
  }

  return <div className="page review-page"><div className="page-title"><span className="eyebrow">Reviewer workspace</span><h1>Check the evidence before settlement.</h1><p>Only the configured admin token can propose a result. This page keeps the token in memory for this tab.</p></div>
    {queue.length === 0 ? <section className="card"><p>No commitments need review right now.</p></section> : <div className="review-layout"><section className="card proof-form"><label className="field"><span>Commitment</span><select value={selected?.id} onChange={(e) => { setId(e.target.value); setOutcome("YES"); setStravaEvidence(null); }}>{queue.map((m) => <option key={m.id} value={m.id}>{m.question}</option>)}</select></label><p><Link to={`/m/${encodeURIComponent(selected!.id)}`}>Open market and full evidence log</Link></p><p>Target: {selected!.commitment?.target} {selected!.commitment?.unit}. Reported: {selected!.commitment?.progress}.</p><p className="muted small">Rule: {selected!.commitment?.evidenceRule}</p><p className="muted small">Checked by: {selected!.commitment?.evidenceSource}{selected!.commitment?.challengeCode ? ` · code ${selected!.commitment.challengeCode}` : ""} · result expected by {new Date(selected!.commitment?.resolveBy ?? selected!.closeAt).toLocaleString()}</p>{selected!.commitment?.resolutionUrl && <p className="small">Results page: <a href={selected!.commitment.resolutionUrl} target="_blank" rel="noreferrer">{selected!.commitment.resolutionUrl}</a><br />YES if: {selected!.commitment.resolutionCriteria}{selected!.commitment.entityUrl && <><br />Entry page: <a href={selected!.commitment.entityUrl} target="_blank" rel="noreferrer">{selected!.commitment.entityUrl}</a></>}</p>}<div className="ai-verdict"><b>Agent: {selected!.commitment?.aiVerdict ?? "no verdict yet"}{selected!.commitment?.aiConfidence != null ? ` · ${Math.round(selected!.commitment.aiConfidence * 100)}% confidence` : ""}</b><p className="small">{selected!.commitment?.aiReason}</p>{selected!.commitment?.aiEvidence && <p className="small muted">Evidence: {selected!.commitment.aiEvidence}</p>}</div>{selected!.commitment?.disputeReason && <p className="review-banner">Dispute: {selected!.commitment.disputeReason}</p>}{selected!.commitment?.evidenceSource === "strava" && <><button className="btn" disabled={!token || busy} onClick={() => void loadStravaEvidence()}>Refresh Strava activity list</button>{stravaEvidence?.marketId === selected!.id && <div className="proof-list"><p className="muted small">Synced {new Date(stravaEvidence.syncedAt).toLocaleString()}. Activity dates and distances are visible only to reviewers.</p>{stravaEvidence.activities.map((activity) => <article key={activity.id}><b>{new Date(activity.startDate).toLocaleString()} · {(activity.distanceMeters / 1000).toFixed(2)} km</b><p className="mono small">Strava activity {activity.id}</p></article>)}</div>}</>}<h2>Submitted proof</h2>{proofs?.length ? proofs.map((p) => <article key={p.id} className="review-proof"><b>{p.value} {selected!.commitment?.unit}</b><p>{p.note}</p>{p.evidenceUrl && <a href={p.evidenceUrl} target="_blank" rel="noreferrer">Open evidence link</a>}</article>) : <p>No proof submitted.</p>}</section><section className="card proof-form"><h2>Record a decision</h2><label className="field"><span>Admin token</span><input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" /></label><label className="field"><span>Outcome</span><select value={outcome} onChange={(e) => setOutcome(e.target.value as SideName | "VOID")}><option>YES</option><option>NO</option>{selected?.status === "closed" && <option>VOID</option>}</select></label><label className="field"><span>Reason and evidence checked</span><textarea value={reason} onChange={(e) => setReason(e.target.value)} minLength={20} maxLength={500} /></label><button className="btn primary" disabled={busy || !token || reason.trim().length < 20} onClick={() => void submit()}>{busy ? "Recording..." : "Propose reviewed result"}</button>{message && <p role="alert" className="err">{message}</p>}</section></div>}
  </div>;
}
