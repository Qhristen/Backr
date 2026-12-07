import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type CommitmentCategory, type CommitmentDraft, type CommitmentEvidenceSource, formatUsdc } from "@backr/sdk";
import { api, useConfig, useWalletInfo } from "../api";
import { useBackrWallet } from "../wallet";
import { useToast } from "../toast";

const defaultDeadline = () => {
  const d = new Date(Date.now() + 7 * 24 * 60 * 60_000);
  d.setMinutes(0, 0, 0);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:00`;
};
const examples = {
  fitness: { goal: "Complete 10 training runs this month", category: "Fitness" as CommitmentCategory, target: "10", unit: "runs", evidenceRule: "A public dated activity log showing each completed run" },
  learning: { goal: "Finish 20 hours of language practice", category: "Learning" as CommitmentCategory, target: "20", unit: "hours", evidenceRule: "A dated practice log that shows each session and total time" },
  building: { goal: "Ship a public beta of my project", category: "Building" as CommitmentCategory, target: "1", unit: "release", evidenceRule: "A public release page with a working link and dated version" },
};

export function CreateCommitment() {
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const example = examples[search.get("template") as keyof typeof examples];
  const qc = useQueryClient();
  const { success } = useToast();
  const { signer, address, createBurner } = useBackrWallet();
  const { data: wallet } = useWalletInfo(address ?? undefined);
  const { data: config } = useConfig();
  const { data: strava } = useQuery({ queryKey: ["strava", address], queryFn: () => api.stravaStatus(address!), enabled: !!address, refetchInterval: false });
  const [goal, setGoal] = useState(example?.goal ?? "");
  const [category, setCategory] = useState<CommitmentCategory>(example?.category ?? "Fitness");
  const [target, setTarget] = useState(example?.target ?? "");
  const [unit, setUnit] = useState(example?.unit ?? "");
  const [deadline, setDeadline] = useState(defaultDeadline);
  const [evidenceRule, setEvidenceRule] = useState(example?.evidenceRule ?? "");
  const [evidenceSource, setEvidenceSource] = useState<CommitmentEvidenceSource>("manual");
  const [stake, setStake] = useState("10");
  const [draft, setDraft] = useState<CommitmentDraft | null>(null);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("strava") !== "connected") return;
    url.searchParams.delete("strava");
    window.history.replaceState(null, "", url);
    void qc.invalidateQueries({ queryKey: ["strava", address] });
    success("Strava connected.");
  }, [address, qc, success]);

  async function connectStrava() {
    if (!signer) return;
    setBusy(true); setError("");
    try {
      const { url } = await api.connectStrava(signer);
      window.location.assign(url);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }

  async function preview(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const next = await api.draftCommitment({ goal, target: Number(target), unit, deadline: new Date(deadline).getTime(), evidenceRule });
      setDraft(next);
      setQuestion(next.question);
      success("Question ready to review.");
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  async function create() {
    if (!signer || !draft) return;
    setBusy(true);
    setError("");
    try {
      const market = await api.createCommitment(signer, {
        goal: draft.goal, category, target: draft.target, unit: draft.unit, deadline: draft.deadline,
        evidenceRule: draft.evidenceRule, evidenceSource, question, stake: config?.mode === "solana" ? 0 : Math.round(Number(stake) * 1_000_000),
      });
      void qc.invalidateQueries({ queryKey: ["markets"] });
      void qc.invalidateQueries({ queryKey: ["wallet"] });
      success("Commitment published.");
      navigate(`/m/${encodeURIComponent(market.id)}`);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <div className="page create-page">
      <div className="page-title"><span className="eyebrow">New commitment</span><h1>Set a measurable goal.</h1><p>Choose a target and proof rule. You can report progress until the deadline.</p></div>
      <div className="create-layout">
        <form className="card create-form" onSubmit={(e) => void preview(e)}>
          <label className="field"><span>What will you do?</span><textarea value={goal} onChange={(e) => { setGoal(e.target.value); setDraft(null); }} placeholder="Run 100 kilometers this month" required minLength={12} maxLength={180} /></label>
          <div className="two-col">
            <label className="field"><span>Category</span><select value={category} onChange={(e) => setCategory(e.target.value as CommitmentCategory)}><option>Fitness</option><option>Learning</option><option>Building</option><option>Creative</option><option>Other</option></select></label>
            <label className="field"><span>Deadline</span><input type="datetime-local" value={deadline} onChange={(e) => { setDeadline(e.target.value); setDraft(null); }} required /></label>
          </div>
          <div className="two-col">
            <label className="field"><span>Target number</span><input type="number" min="0.01" step="any" value={target} onChange={(e) => { setTarget(e.target.value); setDraft(null); }} placeholder="100" required /></label>
            <label className="field"><span>Unit</span><input value={unit} onChange={(e) => { setUnit(e.target.value); setDraft(null); }} placeholder="kilometers" required minLength={2} maxLength={30} /></label>
          </div>
          <label className="field"><span>Evidence source</span><select value={evidenceSource} onChange={(e) => setEvidenceSource(e.target.value as CommitmentEvidenceSource)}><option value="manual">Manual proof and links</option><option value="strava" disabled={!strava?.available}>Strava running activities{strava?.available ? "" : " (not configured)"}</option></select><small>{evidenceSource === "strava" ? "For Fitness goals measured in runs or kilometers. Activities count from publication until the deadline; manually entered activities are excluded." : "Submit dated progress notes and HTTPS links for a reviewer to check."}</small></label>
          {evidenceSource === "strava" && <div className="card inset-card"><p className="small">Strava: {strava?.connected ? "connected to this wallet" : "connection required before publishing"}.</p>{!strava?.connected && <button className="btn" type="button" disabled={busy || !signer} onClick={() => void connectStrava()}>Connect Strava</button>}</div>}
          <label className="field"><span>What proof will count?</span><textarea value={evidenceRule} onChange={(e) => { setEvidenceRule(e.target.value); setDraft(null); }} placeholder="A public activity log showing total distance by the deadline" required minLength={15} maxLength={500} /><small>A reviewer checks the evidence before settlement.</small></label>
          <label className="field"><span>Creator stake in test USDC</span><input type="number" min={config?.mode === "solana" ? "0" : "1"} max={config?.mode === "solana" ? "0" : "100"} step="0.01" value={config?.mode === "solana" ? "0" : stake} onChange={(e) => setStake(e.target.value)} disabled={config?.mode === "solana"} /><small>{config?.mode === "solana" ? "The current on-chain program does not escrow creator stakes. Trading still settles on devnet." : `The simulation ledger holds your stake. The limit is 25% of your balance, up to 100 test USDC. Available: ${formatUsdc(wallet?.usdc ?? 0)} test USDC.`}</small></label>
          {signer && config?.mode === "sim" && (wallet?.usdc ?? 0) < Number(stake) * 1_000_000 && <p className="muted small">Your balance is below this stake. <Link to="/wallet">Get test USDC</Link>.</p>}
          <button className="btn primary" disabled={busy} type="submit">{busy ? "Preparing..." : "Structure the question"}</button>
        </form>
      </div>
      {draft && <section className="card draft-preview"><div className="row between"><h2>Review the market</h2><span className="muted small">{draft.aiAssisted ? "AI assisted wording" : "Structured wording"}</span></div><label className="field"><span>YES or NO question</span><textarea value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={220} /></label><p className="small">{draft.rules}</p>{signer ? <button className="btn primary" disabled={busy || (evidenceSource === "strava" && !strava?.connected)} onClick={() => void create()}>Sign and publish</button> : <button className="btn primary" onClick={() => void createBurner()}>Create a devnet wallet</button>}</section>}
      <section className="guidance-grid" aria-label="How commitments work">
        <div className="card"><span className="guidance-number">01</span><h3>Publish a clear target</h3><p>Set a number, a deadline, and a proof rule before anyone trades.</p></div>
        <div className="card"><span className="guidance-number">02</span><h3>Trade and report progress</h3><p>Orders clear in batch auctions. You can submit progress and evidence until review.</p></div>
        <div className="card"><span className="guidance-number">03</span><h3>Review before payout</h3><p>A reviewer proposes a result. Traders can dispute it during the result window.</p></div>
      </section>
      {error && <p className="err" role="alert">{error}</p>}
    </div>
  );
}
