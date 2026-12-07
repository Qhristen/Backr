import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { type MarketDto, formatUsdc } from "@backr/sdk";
import { api, useCommitmentComments, useCommitmentProofs, useConfig, useMarketEvidence } from "../api";
import { useBackrWallet } from "../wallet";
import { useToast } from "../toast";
import { Countdown } from "./ui";

export function CommitmentDetails({ market }: { market: MarketDto }) {
  const c = market.commitment!;
  const { signer, address } = useBackrWallet();
  const qc = useQueryClient();
  const { success } = useToast();
  const { data: proofs } = useCommitmentProofs(market.id);
  const { data: comments } = useCommitmentComments(market.id);
  const { data: evidence } = useMarketEvidence(market.id, !!market.evidenceHash);
  const { data: config } = useConfig();
  const [value, setValue] = useState(String(c.progress));
  const [note, setNote] = useState("");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [dispute, setDispute] = useState("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const isCreator = address === c.creator;
  const canPost = isCreator && ["open", "proposed", "closed"].includes(market.status);

  async function sendProof() {
    if (!signer) return;
    setBusy(true); setMessage("");
    try {
      if (file) await api.uploadCommitmentProof(signer, market.id, Number(value), note, file);
      else await api.submitCommitmentProof(signer, market.id, Number(value), note, url.trim() || null);
      setNote(""); setUrl(""); setFile(null); setFileKey((key) => key + 1); success("Progress and proof submitted.");
      void qc.invalidateQueries({ queryKey: ["market", market.id] });
    } catch (e) { setMessage((e as Error).message); }
    finally { setBusy(false); }
  }

  async function syncStrava() {
    if (!signer) return;
    setBusy(true); setMessage("");
    try {
      await api.syncStrava(signer, market.id);
      success("Strava progress refreshed.");
      void qc.invalidateQueries({ queryKey: ["market", market.id] });
    } catch (e) { setMessage((e as Error).message); }
    finally { setBusy(false); }
  }

  async function sendDispute() {
    if (!signer) return;
    setBusy(true); setMessage("");
    try {
      await api.disputeCommitment(signer, market.id, dispute.trim());
      setDispute(""); success("Dispute submitted for review.");
      void qc.invalidateQueries({ queryKey: ["market", market.id] });
      void qc.invalidateQueries({ queryKey: ["wallet"] });
    } catch (e) { setMessage((e as Error).message); }
    finally { setBusy(false); }
  }

  async function sendComment() {
    if (!signer) return;
    setBusy(true); setMessage("");
    try {
      await api.postCommitmentComment(signer, market.id, comment);
      setComment(""); success("Comment posted.");
      void qc.invalidateQueries({ queryKey: ["market", market.id, "comments"] });
    } catch (e) { setMessage((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <>
      <section className="card commitment-info">
        <div className="row between"><h2>Commitment</h2><span className={`category-tag category-${c.category.toLowerCase()}`}>{c.category}</span></div>
        <p>{c.goal}</p>
        <div className="commitment-stats"><div><span>Creator</span><b className="mono"><Link to={`/creator/${c.creator}`}>{c.creator.slice(0, 6)}...{c.creator.slice(-6)}</Link></b></div><div><span>Deadline</span><b>{new Date(market.closeAt).toLocaleString()}</b></div><div><span>Target</span><b>{c.target} {c.unit}</b></div><div><span>Creator stake</span><b>{formatUsdc(c.stake)} test USDC</b></div></div>
        <div className="tile-progress"><div className="row between small"><span>{c.evidenceSource === "strava" ? "Strava progress" : "Reported progress"}</span><b>{c.progress} / {c.target} {c.unit}</b></div><div className="progress-track"><span style={{ width: `${Math.min(100, (c.progress / c.target) * 100)}%` }} /></div></div>
        {c.evidenceSource === "strava" && <p className="muted small">Strava activities recorded from publication to deadline. {c.evidenceSyncedAt ? `Last synced ${new Date(c.evidenceSyncedAt).toLocaleString()}.` : "Not synced yet."} {canPost && <button className="btn text-button" disabled={busy} onClick={() => void syncStrava()}>Refresh from Strava</button>}</p>}
        <p className="muted small">Proof rule: {c.evidenceRule}</p>
        {market.status === "closed" && <p className="review-banner">Trading has closed. The result needs evidence review.</p>}
        {c.aiVerdict && <p className="review-banner">AI suggestion: {c.aiVerdict}. {c.aiReason} Human review decides the result.</p>}
        {c.reviewStatus === "disputed" && <p className="review-banner">Disputed by {c.disputeBy?.slice(0, 8)}. {c.disputeReason}</p>}
      </section>

      {canPost && <section className="card proof-form"><h2>{market.status === "closed" ? "Submit final proof" : c.evidenceSource === "strava" ? "Add supporting proof" : "Report progress"}</h2><p className="muted small">Only the creator can post. Notes, links, and attachments are visible to everyone; a reviewer checks them before settlement.{c.evidenceSource === "strava" ? " Manual entries do not change the Strava count." : ""}</p><div className="two-col"><label className="field"><span>Current {c.unit}</span><input type="number" min="0" step="any" value={value} onChange={(e) => setValue(e.target.value)} /></label><label className="field"><span>Evidence link, optional</span><input type="url" placeholder="https://..." value={url} onChange={(e) => setUrl(e.target.value)} disabled={!!file} /></label></div><label className="field"><span>Or attach a file, optional</span><input key={fileKey} type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /><small>PNG, JPEG, or PDF up to 2 MB. The file is public to anyone with the proof link.</small></label><label className="field"><span>What changed?</span><textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Describe the progress and where the number can be checked" /></label><button className="btn primary" disabled={busy || note.trim().length < 10} onClick={() => void sendProof()}>Sign and submit proof</button></section>}

      <section className="card"><h2>Evidence log</h2>{proofs?.length ? <div className="proof-list">{proofs.map((p) => <article key={p.id}><div className="row between"><b>{p.value} {c.unit} {p.source === "strava" ? "· Strava" : ""}</b><time className="muted small">{new Date(p.createdAt).toLocaleString()}</time></div><p>{p.note}</p>{p.evidenceUrl && <a href={p.evidenceUrl} target="_blank" rel="noreferrer">Open submitted evidence</a>}</article>)}</div> : <p className="muted small">No progress reports yet.</p>}</section>
      {evidence && <section className="card"><h2>Resolution record</h2><p><b>{evidence.outcome}</b>. {evidence.reason}</p><p className="muted small mono">SHA-256: {evidence.hash}</p><details><summary>View evidence snapshot</summary><pre className="code small">{evidence.raw}</pre></details></section>}
      <section className="card proof-form"><h2>Discussion</h2>{signer && <><label className="field"><span>Add a comment</span><textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={280} placeholder="Ask about the goal or share encouragement" /></label><button className="btn" disabled={busy || comment.trim().length < 3} onClick={() => void sendComment()}>Sign and post</button></>}{comments?.length ? <div className="proof-list">{comments.map((item) => <article key={item.id}><div className="row between"><b className="mono small">{item.wallet.slice(0, 6)}...{item.wallet.slice(-4)}</b><time className="muted small">{new Date(item.createdAt).toLocaleString()}</time></div><p>{item.text}</p></article>)}</div> : <p className="muted small">No comments yet.</p>}</section>

      {market.status === "result_proposed" && !c.disputeBy && <section className="card proof-form"><h2>Challenge the result</h2><p className="muted small">The dispute window closes in <Countdown to={market.finalizeAt} />. {config?.mode === "sim" ? "A 5 test USDC bond is held until review. It returns if the result changes." : "An admin correction must happen before this on-chain window ends."}</p>{signer ? <><label className="field"><span>What evidence was missed?</span><textarea value={dispute} onChange={(e) => setDispute(e.target.value)} minLength={20} maxLength={500} /></label><button className="btn" disabled={busy || dispute.trim().length < 20} onClick={() => void sendDispute()}>Sign and dispute</button></> : <p><Link to="/wallet">Connect a wallet</Link> to dispute this result.</p>}</section>}
      {message && <p role="alert" className="err small">{message}</p>}
    </>
  );
}
