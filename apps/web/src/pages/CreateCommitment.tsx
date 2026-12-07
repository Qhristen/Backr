import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { COMMITMENT_CATEGORIES, type CommitmentCategory, type CommitmentDraft, type CommitmentEvidenceSource, formatUsdc } from "@backr/sdk";
import { api, useConfig, useWalletInfo } from "../api";
import { useBackrWallet } from "../wallet";
import { useToast } from "../toast";

const pad = (n: number) => String(n).padStart(2, "0");
/** ms → value for <input type="datetime-local"> in the viewer's time zone */
const toLocal = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fromLocal = (v: string) => new Date(v).getTime();
const defaultDeadline = () => {
  const d = new Date(Date.now() + 7 * 24 * 60 * 60_000);
  d.setMinutes(0, 0, 0);
  return toLocal(d.getTime());
};
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const PROMPT_EXAMPLES = [
  "I'll beat World 3 of Celeste by Friday",
  "I'm going to place top 6 in the Solana perps hackathon",
  "I'll run 30 km this week",
  "I'll ship the public beta of my app before the end of the month",
];

const SOURCE_LABEL: Record<CommitmentEvidenceSource, string> = {
  video: "AI video check",
  webpage: "AI results-page check",
  strava: "Strava activities",
  manual: "Manual review",
};
const SOURCE_HELP: Record<CommitmentEvidenceSource, string> = {
  video: "After trading closes you upload a video. The agent checks the goal and that your challenge code is visible, then proposes the result. Traders can still dispute it.",
  webpage: "The agent reads the results page after trading closes and proposes the result once it is published. Traders can still dispute it.",
  strava: "Runs recorded on Strava between publishing and the deadline count. Manually entered activities don't.",
  manual: "You submit dated notes and links; a reviewer decides. Manual markets allow fewer NO shares (half your stake).",
};

const manualExamples = {
  fitness: { goal: "Complete 10 training runs this month", category: "Fitness" as CommitmentCategory, target: "10", unit: "runs", evidenceRule: "A public dated activity log showing each completed run" },
  learning: { goal: "Finish 20 hours of language practice", category: "Learning" as CommitmentCategory, target: "20", unit: "hours", evidenceRule: "A dated practice log that shows each session and total time" },
  building: { goal: "Ship a public beta of my project", category: "Building" as CommitmentCategory, target: "1", unit: "release", evidenceRule: "A public release page with a working link and dated version" },
  gaming: { goal: "Beat the final boss of my current game", category: "Gaming" as CommitmentCategory, target: "1", unit: "boss", evidenceRule: "A continuous video of the win with the challenge code visible on screen or paper" },
};

type SpeechRecognitionLike = { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: ((e: any) => void) | null };
const SpeechRecognitionCtor: (new () => SpeechRecognitionLike) | undefined =
  typeof window === "undefined" ? undefined : ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition);

export function CreateCommitment() {
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const template = search.get("template") as keyof typeof manualExamples | null;
  const example = template ? manualExamples[template] : undefined;
  const qc = useQueryClient();
  const { success } = useToast();
  const { signer, address, createBurner } = useBackrWallet();
  const { data: wallet } = useWalletInfo(address ?? undefined);
  const { data: config } = useConfig();
  const { data: strava } = useQuery({ queryKey: ["strava", address], queryFn: () => api.stravaStatus(address!), enabled: !!address, refetchInterval: false });
  const aiEnabled = config?.aiEnabled ?? false;
  const solana = config?.mode === "solana";
  const minStake = (config?.minCreatorStake ?? 5_000_000) / 1e6;

  // --- prompt path
  const [prompt, setPrompt] = useState(search.get("prompt") ?? "");
  const [change, setChange] = useState("");
  const [rejected, setRejected] = useState("");
  const [listening, setListening] = useState(false);
  const recog = useRef<SpeechRecognitionLike | null>(null);

  // --- manual path
  const [manual, setManual] = useState(!!example && !search.get("prompt"));
  useEffect(() => { if (config && !config.aiEnabled) setManual(true); }, [config]);
  const [goal, setGoal] = useState(example?.goal ?? "");
  const [category, setCategory] = useState<CommitmentCategory>(example?.category ?? "Fitness");
  const [target, setTarget] = useState(example?.target ?? "");
  const [unit, setUnit] = useState(example?.unit ?? "");
  const [deadline, setDeadline] = useState(defaultDeadline);
  const [evidenceRule, setEvidenceRule] = useState(example?.evidenceRule ?? "");
  const [evidenceSource, setEvidenceSource] = useState<CommitmentEvidenceSource>(example?.category === "Gaming" ? "video" : "manual");

  // --- the market card (from either path)
  const [draft, setDraft] = useState<CommitmentDraft | null>(null);
  const [stake, setStake] = useState("10");
  const [busy, setBusy] = useState<"" | "generate" | "change" | "draft" | "publish" | "strava">("");
  const [error, setError] = useState("");

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("strava") !== "connected") return;
    url.searchParams.delete("strava");
    window.history.replaceState(null, "", url);
    void qc.invalidateQueries({ queryKey: ["strava", address] });
    success("Strava connected.");
  }, [address, qc, success]);

  useEffect(() => () => recog.current?.stop(), []);

  const patch = (p: Partial<CommitmentDraft>) => setDraft((d) => (d ? { ...d, ...p } : d));

  function adopt(next: CommitmentDraft) {
    setDraft(next);
    setRejected("");
    if (next.suggestedStake) setStake(String(Math.max(minStake, next.suggestedStake / 1e6)));
  }

  function toggleMic() {
    if (!SpeechRecognitionCtor) return;
    if (listening) { recog.current?.stop(); return; }
    const r = new SpeechRecognitionCtor();
    r.lang = navigator.language || "en-US";
    r.interimResults = true;
    r.continuous = false;
    const before = prompt.trim();
    r.onresult = (e: any) => {
      const text = Array.from(e.results as ArrayLike<any>).map((x: any) => x[0]?.transcript ?? "").join("");
      setPrompt(before ? `${before} ${text}` : text);
    };
    r.onerror = (e: any) => { if (e?.error && e.error !== "no-speech" && e.error !== "aborted") setError(`Voice input: ${e.error}`); };
    r.onend = () => setListening(false);
    recog.current = r;
    setError("");
    setListening(true);
    r.start();
  }

  async function generate(e?: FormEvent) {
    e?.preventDefault();
    if (prompt.trim().length < 8) { setError("Say a little more about what you'll do and by when."); return; }
    recog.current?.stop();
    setBusy("generate"); setError(""); setRejected("");
    try {
      const out = await api.generateCommitment(prompt.trim(), { timeZone: timeZone() });
      if (out.ok) { adopt(out.draft); setChange(""); }
      else { setDraft(null); setRejected(out.reason); }
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(""); }
  }

  async function applyChange(e: FormEvent) {
    e.preventDefault();
    if (!draft || change.trim().length < 3) return;
    setBusy("change"); setError("");
    try {
      const out = await api.generateCommitment(change.trim(), { timeZone: timeZone(), previous: draft });
      if (out.ok) { adopt(out.draft); setChange(""); success("Market updated."); }
      else setError(out.reason);
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(""); }
  }

  async function draftManual(e: FormEvent) {
    e.preventDefault();
    setBusy("draft"); setError("");
    try {
      const next = await api.draftCommitment({ goal, target: Number(target), unit, deadline: fromLocal(deadline), evidenceRule });
      adopt({ ...next, category, evidenceSource, marketClass: 1, resolveBy: next.resolveBy ?? next.deadline });
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(""); }
  }

  async function connectStrava() {
    if (!signer) return;
    setBusy("strava"); setError("");
    try {
      const { url } = await api.connectStrava(signer);
      window.location.assign(url);
    } catch (err) { setError((err as Error).message); setBusy(""); }
  }

  async function publish() {
    if (!signer || !draft) return;
    setBusy("publish"); setError("");
    try {
      const source = draft.evidenceSource ?? "manual";
      const market = await api.createCommitment(signer, {
        goal: draft.goal,
        category: draft.category ?? "Other",
        target: draft.target,
        unit: draft.unit,
        deadline: draft.deadline,
        evidenceRule: draft.evidenceRule,
        question: draft.question,
        stake: solana ? 0 : Math.round(Number(stake) * 1_000_000),
        evidenceSource: source,
        marketClass: draft.marketClass ?? 1,
        resolveBy: draft.resolveBy ?? draft.deadline,
        resolutionUrl: source === "webpage" ? draft.resolutionUrl ?? null : null,
        resolutionCriteria: source === "webpage" ? draft.resolutionCriteria ?? null : null,
        entityUrl: source === "webpage" ? draft.entityUrl ?? null : null,
        challengeCode: draft.challengeCode,
      });
      void qc.invalidateQueries({ queryKey: ["markets"] });
      void qc.invalidateQueries({ queryKey: ["wallet"] });
      success("Market published. Share it so people can back you.");
      navigate(`/m/${encodeURIComponent(market.id)}`);
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(""); }
  }

  const source = draft?.evidenceSource ?? "manual";
  const stakeNum = Number(stake) || 0;
  const noCapShares = solana ? 0 : stakeNum * (source === "manual" ? 0.5 : 1);
  const lowBalance = !!signer && !solana && (wallet?.usdc ?? 0) < stakeNum * 1_000_000;
  const stakeTooLow = !solana && stakeNum < minStake;
  const stravaBlocked = source === "strava" && !strava?.connected;

  return (
    <div className="page create-page">
      <div className="page-title">
        <span className="eyebrow">New market</span>
        <h1>Back yourself.</h1>
        <p>Say what you'll do and by when. The agent turns it into a YES/NO market with a clear way to check the result. You review it, put up a stake, and publish.</p>
      </div>

      <div className="create-layout">
        {!manual && (
          <form className="card create-form prompt-card" onSubmit={(e) => void generate(e)}>
            {!aiEnabled && config && (
              <p className="small muted">The AI market builder isn't configured on this server. <button type="button" className="text-button" onClick={() => setManual(true)}>Fill in the form instead</button>.</p>
            )}
            <label className="field">
              <span>What are you going to do?</span>
              <div className="prompt-box">
                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void generate(); }}
                  placeholder="I'm going to beat the Forsaken City level in Celeste by Sunday"
                  maxLength={600}
                  disabled={!aiEnabled}
                />
                {SpeechRecognitionCtor && aiEnabled && (
                  <button type="button" className={`mic-btn${listening ? " on" : ""}`} onClick={toggleMic} aria-pressed={listening} aria-label={listening ? "Stop voice input" : "Speak your challenge"} title={listening ? "Stop" : "Speak"}>
                    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.93V21h2v-2.07A7 7 0 0 0 19 12h-2Z" /></svg>
                  </button>
                )}
              </div>
              {listening && <small className="listening">Listening… speak your challenge, then pause.</small>}
            </label>
            <div className="example-chips" aria-label="Examples">
              {PROMPT_EXAMPLES.map((p) => (
                <button key={p} type="button" className="chip" disabled={!aiEnabled} onClick={() => setPrompt(p)}>{p}</button>
              ))}
            </div>
            <div className="row gap">
              <button className="btn primary" type="submit" disabled={!aiEnabled || !!busy}>{busy === "generate" ? "Building your market…" : draft ? "Start over from this" : "Build my market"}</button>
              <button type="button" className="text-button" onClick={() => setManual(true)}>Fill in manually</button>
            </div>
          </form>
        )}

        {manual && (
          <form className="card create-form" onSubmit={(e) => void draftManual(e)}>
            <div className="row between"><h2 className="form-heading">Fill in the market</h2>{aiEnabled && <button type="button" className="text-button" onClick={() => setManual(false)}>Describe it in words instead</button>}</div>
            <label className="field"><span>What will you do?</span><textarea value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Run 100 kilometers this month" required minLength={12} maxLength={180} /></label>
            <div className="two-col">
              <label className="field"><span>Category</span><select value={category} onChange={(e) => { const c = e.target.value as CommitmentCategory; setCategory(c); if (c === "Gaming") setEvidenceSource("video"); }}>{COMMITMENT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
              <label className="field"><span>Trading closes</span><input type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} required /></label>
            </div>
            <div className="two-col">
              <label className="field"><span>Target number</span><input type="number" min="0.01" step="any" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="100" required /></label>
              <label className="field"><span>Unit</span><input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="kilometers" required minLength={2} maxLength={30} /></label>
            </div>
            <label className="field">
              <span>How is it checked?</span>
              <select value={evidenceSource} onChange={(e) => setEvidenceSource(e.target.value as CommitmentEvidenceSource)}>
                <option value="video" disabled={!aiEnabled}>{SOURCE_LABEL.video}{aiEnabled ? "" : " (needs the AI agent)"}</option>
                <option value="manual">{SOURCE_LABEL.manual}</option>
                <option value="strava" disabled={!strava?.available}>{SOURCE_LABEL.strava}{strava?.available ? "" : " (not configured)"}</option>
              </select>
              <small>{SOURCE_HELP[evidenceSource]} Results pages (e.g. a hackathon) are set up by describing the market in words.</small>
            </label>
            <label className="field"><span>What proof will count?</span><textarea value={evidenceRule} onChange={(e) => setEvidenceRule(e.target.value)} placeholder="A public activity log showing total distance by the deadline" required minLength={15} maxLength={500} /></label>
            <button className="btn primary" disabled={!!busy} type="submit">{busy === "draft" ? "Preparing…" : "Preview the market"}</button>
          </form>
        )}
      </div>

      {rejected && (
        <section className="card draft-preview rejected-card" role="status">
          <h2>The agent can't make this a market</h2>
          <p>{rejected}</p>
          <p className="small muted">Backr markets are about you: something you do, or a result you take part in that a public source decides. Try rephrasing it around your own effort.</p>
        </section>
      )}

      {draft && (
        <section className="card draft-preview market-card-editor" aria-label="Your market">
          <div className="row between">
            <h2>Your market</h2>
            <div className="row gap">
              <span className="pill">{draft.marketClass === 2 ? "Decided by a public result" : "Decided by your effort"}</span>
              <span className="pill verify-badge">{SOURCE_LABEL[source]}</span>
            </div>
          </div>
          {draft.note && <p className="small muted agent-note">🤖 {draft.note}</p>}

          <label className="field"><span>YES/NO question traders will see</span><textarea className="question-input" value={draft.question} onChange={(e) => patch({ question: e.target.value })} maxLength={220} /></label>

          <div className="two-col">
            <label className="field"><span>Goal</span><input value={draft.goal} onChange={(e) => patch({ goal: e.target.value })} maxLength={180} /></label>
            <label className="field"><span>Category</span><select value={draft.category ?? "Other"} onChange={(e) => patch({ category: e.target.value as CommitmentCategory })}>{COMMITMENT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
          </div>
          <div className="two-col">
            <label className="field"><span>Target</span><input type="number" min="0.01" step="any" value={draft.target} onChange={(e) => patch({ target: Number(e.target.value) })} /></label>
            <label className="field"><span>Unit</span><input value={draft.unit} onChange={(e) => patch({ unit: e.target.value })} maxLength={30} /></label>
          </div>
          <div className="two-col">
            <label className="field"><span>Trading closes</span><input type="datetime-local" value={toLocal(draft.deadline)} onChange={(e) => { const t = fromLocal(e.target.value); patch({ deadline: t, resolveBy: Math.max(t, draft.resolveBy ?? t) }); }} /></label>
            <label className="field"><span>Result known by</span><input type="datetime-local" value={toLocal(draft.resolveBy ?? draft.deadline)} min={toLocal(draft.deadline)} onChange={(e) => patch({ resolveBy: fromLocal(e.target.value) })} /><small>If there's no clear result by then, a reviewer decides or voids the market.</small></label>
          </div>
          <label className="field">
            <span>How it's checked</span>
            <select value={source} onChange={(e) => patch({ evidenceSource: e.target.value as CommitmentEvidenceSource })}>
              <option value="video" disabled={!aiEnabled}>{SOURCE_LABEL.video}</option>
              <option value="webpage" disabled={!aiEnabled}>{SOURCE_LABEL.webpage}</option>
              <option value="manual">{SOURCE_LABEL.manual}</option>
              <option value="strava" disabled={!strava?.available}>{SOURCE_LABEL.strava}</option>
            </select>
            <small>{SOURCE_HELP[source]}</small>
          </label>
          {source === "strava" && (
            <div className="card inset-card"><p className="small">Strava: {strava?.connected ? "connected to this wallet" : "connect it before publishing"}.</p>{!strava?.connected && <button className="btn" type="button" disabled={!!busy || !signer} onClick={() => void connectStrava()}>Connect Strava</button>}</div>
          )}
          {source === "webpage" && (
            <>
              <label className="field"><span>Results page</span><input type="url" value={draft.resolutionUrl ?? ""} onChange={(e) => patch({ resolutionUrl: e.target.value })} placeholder="https://hackathon.example.com/winners" /><small>Where the winners or results will be published.</small></label>
              <label className="field"><span>What counts as YES on that page</span><input value={draft.resolutionCriteria ?? ""} onChange={(e) => patch({ resolutionCriteria: e.target.value })} maxLength={300} placeholder="Project 'Backr' is listed in places 1–6" /></label>
              <label className="field"><span>Your entry page</span><input type="url" value={draft.entityUrl ?? ""} onChange={(e) => patch({ entityUrl: e.target.value })} placeholder="https://github.com/you/your-project" /><small>A page you control that identifies your entry, such as a submission or GitHub README.</small></label>
            </>
          )}
          <label className="field"><span>Proof rule</span><textarea value={draft.evidenceRule} onChange={(e) => patch({ evidenceRule: e.target.value })} maxLength={500} /></label>

          {draft.challengeCode && (source === "video" || source === "webpage") && (
            <div className="card inset-card challenge-card">
              <div className="challenge-code">{draft.challengeCode}</div>
              <p className="small">
                {source === "video"
                  ? "Your challenge code. Show it in your proof video (on paper, on screen or in game chat). It proves the clip was recorded after the market opened."
                  : "Your challenge code. Add it to your entry page before publishing, so the agent can tie the result to you. Publishing checks for it."}
              </p>
            </div>
          )}

          {aiEnabled && (
            <form className="change-row" onSubmit={(e) => void applyChange(e)}>
              <input value={change} onChange={(e) => setChange(e.target.value)} placeholder="Ask for a change, e.g. “make it top 3” or “move the deadline to Friday”" maxLength={300} aria-label="Ask the agent for a change" />
              <button className="btn" type="submit" disabled={!!busy || change.trim().length < 3}>{busy === "change" ? "Updating…" : "Change it"}</button>
            </form>
          )}

          <div className="stake-block">
            <label className="field">
              <span>Your stake (test USDC)</span>
              <input type="number" min={solana ? 0 : minStake} max={solana ? 0 : 100} step="0.01" value={solana ? "0" : stake} onChange={(e) => setStake(e.target.value)} disabled={solana} />
              <small>
                {solana
                  ? "On devnet the program doesn't escrow creator stakes yet. Trading still settles on-chain."
                  : `Minimum ${minStake} USDC, at most 25% of your balance (${formatUsdc(wallet?.usdc ?? 0)} available). You get it back on YES or VOID; on NO it goes to the treasury.`}
              </small>
            </label>
            {!solana && (
              <p className="small stake-explainer">
                <b>Your stake sets your market's size.</b> Traders can hold at most <b>{noCapShares.toLocaleString(undefined, { maximumFractionDigits: 2 })} NO shares</b>, so nobody, including you from another wallet, can win more by betting on your failure than you'd lose.
              </p>
            )}
            {lowBalance && <p className="muted small">Your balance is below this stake. <Link to="/wallet">Get test USDC</Link>.</p>}
          </div>

          <div className="row gap">
            {signer ? (
              <button className="btn primary" disabled={!!busy || stakeTooLow || lowBalance || stravaBlocked} onClick={() => void publish()}>
                {busy === "publish" ? (source === "webpage" ? "Checking your entry page…" : "Publishing…") : "Sign and publish"}
              </button>
            ) : (
              <button className="btn primary" onClick={() => void createBurner()}>Create a devnet wallet</button>
            )}
            <span className="small muted">{draft.aiAssisted ? "Drafted by the agent. Check it before you sign." : "Check the wording before you sign."}</span>
          </div>
        </section>
      )}

      {!draft && !rejected && (
        <section className="guidance-grid" aria-label="How it works">
          <div className="card"><span className="guidance-number">01</span><h3>Say it</h3><p>Type or speak a challenge. The agent writes a clear question, dates and a way to check it.</p></div>
          <div className="card"><span className="guidance-number">02</span><h3>Stake and share</h3><p>Your stake caps how much anyone can bet against you. Friends and bots trade in batch auctions.</p></div>
          <div className="card"><span className="guidance-number">03</span><h3>Prove it</h3><p>The agent checks your video or the results page and proposes the result. Traders can dispute it before payout.</p></div>
        </section>
      )}
      {error && <p className="err" role="alert">{error}</p>}
    </div>
  );
}
