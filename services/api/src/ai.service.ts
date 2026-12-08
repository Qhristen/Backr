/**
 * Gemini-backed agent: turns plain-language challenges into markets and checks evidence
 * (results pages via URL context, proof videos natively, images via vision). Every call fails safe:
 * on any error the result is INCONCLUSIVE and a human reviewer decides.
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { GoogleGenAI, ThinkingLevel, type GenerateContentResponse, type Part } from "@google/genai";
import { Injectable, Logger } from "@nestjs/common";
import { COMMITMENT_CATEGORIES, type CommitmentCategory, type CommitmentDraft, type CommitmentEvidenceSource, type MarketClass } from "@backr/shared";
import { config } from "./config.js";

export type Verdict = "YES" | "NO" | "INCONCLUSIVE";
export interface Assessment {
  verdict: Verdict;
  reason: string;
  confidence: number;
  /** short quote or observation the verdict rests on */
  evidence: string;
  /** challenge code found where it had to appear */
  codeSeen: boolean;
  /** extra raw material to hash into the on-chain evidence record */
  snapshot: string;
}
const INCONCLUSIVE = (reason: string): Assessment => ({ verdict: "INCONCLUSIVE", reason, confidence: 0, evidence: "", codeSeen: false, snapshot: "" });

export interface GeneratedMarket {
  goal: string;
  category: CommitmentCategory;
  marketClass: MarketClass;
  target: number;
  unit: string;
  closeAt: number;
  resolveBy: number;
  evidenceSource: Exclude<CommitmentEvidenceSource, "strava">;
  resolutionUrl: string | null;
  resolutionCriteria: string | null;
  entityUrl: string | null;
  evidenceRule: string;
  question: string;
  suggestedStake: number;
  note: string;
}

/** Videos up to this size go inline in the request; larger ones go through the Files API. */
const INLINE_VIDEO_BYTES = 18 * 1024 * 1024;

const GENERATE_SYSTEM = `You turn a person's plain-language challenge about themselves into one binary prediction market for Backr, a devnet app where friends trade YES/NO on whether the creator meets their own commitment.

Rules:
- The creator must be the subject. Class 1: the creator's own effort decides (fitness, learning, building, a game level, creative work). Class 2: the creator takes part and a public third party decides and publishes the result (winning or placing in a hackathon or competition, getting accepted to a program, reaching a public ranking). Reject anything not about the creator (sports, prices, elections, other people), anything harmful, sexual, medical, or illegal, and anything no one could verify.
- Choose the evidence source:
  - "webpage" for class 2: the result will appear on a public page (resolutionUrl). resolutionCriteria says exactly what must appear there for YES (name of the creator's project or handle, and the placement). entityUrl is the creator's own public page for that entry (submission page, GitHub repo or profile) where they will paste a challenge code to prove it is theirs; leave it empty if unknown.
  - "video" for class 1 goals a short screen or phone recording can show (game levels, a lift, a run on a treadmill, a performance). The evidence rule must say the video has to show the market's challenge code (on screen, on paper, or in game chat) and the achievement.
  - "manual" only when neither fits (dated links, documents, screenshots).
- Dates: closeAt is when trading closes. For class 2, closeAt must be before the deciding party starts deciding (e.g. the submission deadline), and resolveBy is when results are expected plus a little slack. For class 1, closeAt is the deadline of the attempt and resolveBy is closeAt plus 24 hours for uploading proof. closeAt must be at least the minimum given and within one year. Use ISO 8601 with timezone offset. Resolve relative dates ("Friday", "this month") from the current time and timezone given.
- target is a positive number and unit a short noun phrase (e.g. 1 "level cleared", 100 "kilometers", 1 "top-6 placement").
- question: one neutral yes/no question that starts with "Will", names the measurable target and the deadline date including the year, ends with "?", at most 200 characters. Refer to the creator by the project or handle when given, otherwise as "the creator".
- evidenceRule: 15 to 400 characters, what a reviewer or the agent checks.
- suggestedStakeUsdc: an integer between 5 and 25.
- note: one short sentence explaining your choices.
- Facts you do not know (an event's official page, its submission deadline, when results are announced): look them up with Google Search, and read pages given in the challenge with URL context. Never guess a URL or a date. resolutionUrl must be a page you found or were given (prefer the official results or announcement page); if you cannot find one, leave it empty and say in the note that the creator must add it. For class 2, closeAt must also be in the future: if judging has already started, close trading at the minimum allowed time.
- When "previous" is given, apply the requested change to it and keep everything else the same.
If you reject, set ok to false, explain in rejectReason (one sentence, friendly), and fill the other fields with empty strings or 0.`;

const GENERATE_SCHEMA = {
  type: "object",
  required: ["ok", "rejectReason", "goal", "category", "marketClass", "target", "unit", "closeAt", "resolveBy", "evidenceSource", "resolutionUrl", "resolutionCriteria", "entityUrl", "evidenceRule", "question", "suggestedStakeUsdc", "note"],
  properties: {
    ok: { type: "boolean" },
    rejectReason: { type: "string" },
    goal: { type: "string" },
    category: { type: "string", enum: [...COMMITMENT_CATEGORIES] },
    marketClass: { type: "integer", minimum: 1, maximum: 2 },
    target: { type: "number" },
    unit: { type: "string" },
    closeAt: { type: "string", description: "ISO 8601 with offset" },
    resolveBy: { type: "string", description: "ISO 8601 with offset" },
    evidenceSource: { type: "string", enum: ["video", "webpage", "manual"] },
    resolutionUrl: { type: "string" },
    resolutionCriteria: { type: "string" },
    entityUrl: { type: "string" },
    evidenceRule: { type: "string" },
    question: { type: "string" },
    suggestedStakeUsdc: { type: "integer" },
    note: { type: "string" },
  },
};

const VERDICT_SCHEMA = {
  type: "object",
  required: ["verdict", "codeSeen", "evidence", "redFlags", "confidence", "reason"],
  properties: {
    verdict: { type: "string", enum: ["YES", "NO", "INCONCLUSIVE"] },
    codeSeen: { type: "boolean" },
    evidence: { type: "string" },
    redFlags: { type: "array", items: { type: "string" } },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    reason: { type: "string" },
  },
};

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Pull the JSON object out of a text answer (used when a schema can't be combined with a tool). */
function parseJsonText(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "");
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object in the answer");
  return JSON.parse(t.slice(start, end + 1));
}

@Injectable()
export class AiService {
  private readonly log = new Logger("AI");
  private readonly client = config.ai.enabled ? new GoogleGenAI({ apiKey: config.ai.apiKey }) : null;

  get enabled() {
    return !!this.client;
  }

  /**
   * One structured-output request; returns the parsed JSON and the raw response, or null when the
   * request was blocked or returned nothing usable.
   */
  private async structured<T>(opts: {
    system: string;
    parts: Part[];
    schema: Record<string, unknown>;
    thinking: ThinkingLevel;
    urlContext?: boolean;
    /** let the model look facts up (event dates, official results pages) */
    googleSearch?: boolean;
  }): Promise<{ data: T; response: GenerateContentResponse } | null> {
    if (!this.client) return null;
    const call = (withSchema: boolean) =>
      this.client!.models.generateContent({
        model: config.ai.model,
        contents: [{ role: "user", parts: opts.parts }],
        config: {
          systemInstruction: withSchema
            ? opts.system
            : `${opts.system}\n\nAnswer with only a JSON object matching this JSON Schema, no other text:\n${JSON.stringify(opts.schema)}`,
          ...(withSchema ? { responseMimeType: "application/json", responseJsonSchema: opts.schema } : {}),
          thinkingConfig: { thinkingLevel: opts.thinking },
          ...(opts.urlContext || opts.googleSearch
            ? { tools: [...(opts.googleSearch ? [{ googleSearch: {} }] : []), ...(opts.urlContext ? [{ urlContext: {} }] : [])] }
            : {}),
        },
      });

    let response: GenerateContentResponse;
    try {
      response = await call(true);
    } catch (error) {
      // JSON output together with a built-in tool is a preview feature; ask for JSON text instead.
      if (!opts.urlContext && !opts.googleSearch) throw error;
      this.log.warn(`schema + tools rejected (${(error as Error).message.slice(0, 160)}); retrying with JSON text`);
      response = await call(false);
    }
    if (response.promptFeedback?.blockReason) {
      this.log.warn(`request blocked: ${response.promptFeedback.blockReason}`);
      return null;
    }
    const text = response.text;
    if (!text) {
      this.log.warn(`empty answer (finish reason ${response.candidates?.[0]?.finishReason ?? "unknown"})`);
      return null;
    }
    return { data: parseJsonText(text) as T, response };
  }

  // ---------------------------------------------------------------- market generation

  async generateMarket(prompt: string, ctx: { now: number; timeZone: string; minCloseAt: number; previous?: CommitmentDraft | null }): Promise<{ ok: true; market: GeneratedMarket } | { ok: false; reason: string }> {
    if (!this.client) return { ok: false, reason: "The AI market builder is not configured on this server. Use the manual form." };
    try {
      const input = {
        challenge: prompt,
        now: new Date(ctx.now).toISOString(),
        timeZone: ctx.timeZone,
        minimumCloseAt: new Date(ctx.minCloseAt).toISOString(),
        previous: ctx.previous
          ? { ...ctx.previous, deadline: new Date(ctx.previous.deadline).toISOString(), resolveBy: ctx.previous.resolveBy ? new Date(ctx.previous.resolveBy).toISOString() : null }
          : null,
      };
      const out = await this.structured<Record<string, any>>({
        system: GENERATE_SYSTEM,
        parts: [{ text: JSON.stringify(input) }],
        schema: GENERATE_SCHEMA,
        thinking: ThinkingLevel.MEDIUM,
        googleSearch: true,
        urlContext: true,
      });
      if (!out) return { ok: false, reason: "The market builder could not draft this challenge. Try rephrasing it." };
      const d = out.data;
      if (!d.ok) return { ok: false, reason: String(d.rejectReason || "This challenge cannot become a Backr market.") };
      const closeAt = Date.parse(d.closeAt);
      const resolveBy = Date.parse(d.resolveBy);
      if (!Number.isFinite(closeAt) || !Number.isFinite(resolveBy)) return { ok: false, reason: "The market builder returned an invalid date. Try stating the deadline more clearly." };
      const url = (v: unknown) => (typeof v === "string" && /^https:\/\//i.test(v.trim()) ? v.trim() : null);
      return {
        ok: true,
        market: {
          goal: String(d.goal),
          category: COMMITMENT_CATEGORIES.includes(d.category) ? d.category : "Other",
          marketClass: Number(d.marketClass) === 2 ? 2 : 1,
          target: Number(d.target),
          unit: String(d.unit),
          closeAt,
          resolveBy: Math.max(resolveBy, closeAt),
          evidenceSource: d.evidenceSource === "webpage" || d.evidenceSource === "video" ? d.evidenceSource : "manual",
          resolutionUrl: url(d.resolutionUrl),
          resolutionCriteria: String(d.resolutionCriteria || "") || null,
          entityUrl: url(d.entityUrl),
          evidenceRule: String(d.evidenceRule),
          question: String(d.question).trim().replace(/\s+/g, " "),
          suggestedStake: Math.min(25, Math.max(5, Math.round(Number(d.suggestedStakeUsdc) || 10))) * 1_000_000,
          note: String(d.note ?? ""),
        },
      };
    } catch (error) {
      this.log.warn(`generateMarket failed: ${(error as Error).message}`);
      return { ok: false, reason: "The market builder failed. Try again or use the manual form." };
    }
  }

  /** Manual-form helper: reword a structured goal as a yes/no question. */
  async commitmentQuestion(goal: string, target: number, unit: string, deadline: number): Promise<string | null> {
    if (!this.client) return null;
    try {
      const out = await this.structured<{ question: string }>({
        system: "Rewrite the user's measurable personal goal as one neutral yes/no prediction question that starts with \"Will\" and ends with \"?\". Keep the numeric target, unit, and deadline date including the year. Do not add facts or advice.",
        parts: [{ text: JSON.stringify({ goal, target, unit, deadline: new Date(deadline).toISOString() }) }],
        schema: { type: "object", required: ["question"], properties: { question: { type: "string" } } },
        thinking: ThinkingLevel.LOW,
      });
      const question = String(out?.data.question ?? "").trim().replace(/\s+/g, " ");
      return question.length >= 20 && question.length <= 220 && question.endsWith("?") && question.toLowerCase().startsWith("will ") && question.includes(String(new Date(deadline).getUTCFullYear())) ? question : null;
    } catch (error) {
      this.log.warn(`Commitment draft failed: ${(error as Error).message}`);
      return null;
    }
  }

  // ---------------------------------------------------------------- evidence checks

  private toAssessment(d: { verdict: string; codeSeen: boolean; evidence: string; redFlags: string[]; confidence: number; reason: string }, maxConfidence: number, snapshot: string): Assessment {
    const verdict: Verdict = d.verdict === "YES" || d.verdict === "NO" ? d.verdict : "INCONCLUSIVE";
    const flags = (d.redFlags ?? []).filter(Boolean);
    const reason = `${String(d.reason ?? "").slice(0, 300)}${flags.length ? ` Red flags: ${flags.join("; ").slice(0, 200)}` : ""}`;
    return { verdict, reason, confidence: Math.min(maxConfidence, Math.max(0, Number(d.confidence) || 0)), evidence: String(d.evidence ?? "").slice(0, 500), codeSeen: !!d.codeSeen, snapshot };
  }

  /** Our own copy of the page at check time, hashed into the evidence record. */
  private async pageSnapshot(url: string): Promise<{ status: number; sha256: string; bytes: number } | null> {
    try {
      const res = await fetch(url, { headers: { "user-agent": "Backr verification bot" }, signal: AbortSignal.timeout(15_000), redirect: "follow" });
      const body = Buffer.from(await res.arrayBuffer());
      return { status: res.status, sha256: sha256(body), bytes: body.length };
    } catch {
      return null;
    }
  }

  /** Read a public results page and decide whether the criteria are met. */
  async assessWebpage(a: { url: string; criteria: string; goal: string; afterResolveBy: boolean }): Promise<Assessment> {
    if (!this.client) return INCONCLUSIVE("No AI agent configured. A reviewer must check the results page.");
    try {
      const [out, page] = await Promise.all([
        this.structured<any>({
          system: `You resolve a prediction market from a public results page. Read the URL with URL context. Decide only from what the page says.
- YES: the page clearly shows the criteria are met. Quote the exact text in "evidence".
- NO: the page shows final results and the criteria are not met${a.afterResolveBy ? ", or the results deadline has passed and the page still does not show the criteria met" : ""}.
- INCONCLUSIVE: results are not published yet, the page could not be read, or it is ambiguous.
codeSeen is always false here. confidence is 0..1. Keep reason under 300 characters.`,
          parts: [{ text: `Results page: ${a.url}\nMarket goal: ${a.goal}\nYES criteria: ${a.criteria}\nResults deadline passed: ${a.afterResolveBy ? "yes" : "no"}` }],
          schema: VERDICT_SCHEMA,
          thinking: ThinkingLevel.HIGH,
          urlContext: true,
        }),
        this.pageSnapshot(a.url),
      ]);
      if (!out) return INCONCLUSIVE("The agent could not read the results page. A reviewer must check it.");
      const retrieved = out.response.candidates?.[0]?.urlContextMetadata?.urlMetadata ?? [];
      const ok = retrieved.some((m) => String(m.urlRetrievalStatus) === "URL_RETRIEVAL_STATUS_SUCCESS");
      if (!ok) return INCONCLUSIVE(`The results page could not be fetched (${retrieved.map((m) => m.urlRetrievalStatus).join(", ") || "no retrieval"}). A reviewer must check it.`);
      const snapshot = JSON.stringify({ url: a.url, retrieval: retrieved, page, model: config.ai.model, answer: out.response.text ?? "" });
      return this.toAssessment(out.data, 0.95, snapshot);
    } catch (error) {
      this.log.warn(`assessWebpage failed: ${(error as Error).message}`);
      return INCONCLUSIVE("The agent check failed. A reviewer must check the results page.");
    }
  }

  /** Check that a page the creator controls carries the market's challenge code. */
  async pageHasCode(url: string, code: string): Promise<boolean> {
    try {
      const res = await fetch(url, { headers: { "user-agent": "Backr verification bot" }, signal: AbortSignal.timeout(15_000), redirect: "follow" });
      if (res.ok && (await res.text()).includes(code)) return true;
    } catch {
      /* fall through to the agent (script-rendered pages) */
    }
    if (!this.client) return false;
    try {
      const out = await this.structured<{ found: boolean }>({
        system: "Read the URL with URL context and report whether the exact code string appears anywhere on the page.",
        parts: [{ text: `URL: ${url}\nCode: ${code}` }],
        schema: { type: "object", required: ["found"], properties: { found: { type: "boolean" } } },
        thinking: ThinkingLevel.LOW,
        urlContext: true,
      });
      return !!out?.data.found;
    } catch (error) {
      this.log.warn(`pageHasCode failed: ${(error as Error).message}`);
      return false;
    }
  }

  /** A video as a request part: inline when small, otherwise uploaded through the Files API. */
  private async videoPart(path: string, mimeType: string): Promise<{ part: Part; cleanup: () => Promise<void> }> {
    const size = (await stat(path)).size;
    if (size <= INLINE_VIDEO_BYTES) {
      return { part: { inlineData: { mimeType, data: (await readFile(path)).toString("base64") } }, cleanup: async () => {} };
    }
    const uploaded = await this.client!.files.upload({ file: path, config: { mimeType } });
    let file = uploaded;
    for (let i = 0; i < 60 && String(file.state) === "PROCESSING"; i++) {
      await sleep(3000);
      file = await this.client!.files.get({ name: uploaded.name! });
    }
    if (String(file.state) !== "ACTIVE" || !file.uri) throw new Error(`uploaded video not ready (state ${file.state})`);
    return {
      part: { fileData: { fileUri: file.uri, mimeType: file.mimeType ?? mimeType } },
      cleanup: async () => {
        await this.client!.files.delete({ name: uploaded.name! }).catch(() => undefined);
      },
    };
  }

  /**
   * Judge a proof video (watched natively) or still images against the goal; the challenge code
   * must be visible. Frames are the fallback when the video itself can't be sent.
   */
  async assessVisual(a: {
    kind: "video" | "images";
    video?: { path: string; mimeType: string; sha256: string };
    images: { jpegBase64: string; label: string; mediaType?: "image/jpeg" | "image/png" }[];
    goal: string;
    target: number;
    unit: string;
    evidenceRule: string;
    challengeCode: string | null;
    note: string;
    meta?: string;
  }): Promise<Assessment> {
    if (!this.client) return INCONCLUSIVE("No AI agent configured. A reviewer must check the proof.");
    if (!a.video && !a.images.length) return INCONCLUSIVE("No images could be read from the proof.");
    let cleanup = async () => {};
    try {
      const parts: Part[] = [];
      let mode: "video" | "frames" | "images" = a.kind === "images" ? "images" : "frames";
      if (a.video) {
        const v = await this.videoPart(a.video.path, a.video.mimeType);
        parts.push(v.part);
        cleanup = v.cleanup;
        mode = "video";
      } else {
        for (const img of a.images) {
          parts.push({ text: img.label });
          parts.push({ inlineData: { mimeType: img.mediaType ?? "image/jpeg", data: img.jpegBase64 } });
        }
      }
      parts.push({
        text: JSON.stringify({ goal: a.goal, target: `${a.target} ${a.unit}`, evidenceRule: a.evidenceRule, challengeCode: a.challengeCode, creatorNote: a.note, ...(a.meta ? { fileInfo: a.meta } : {}) }),
      });
      const what =
        mode === "video" ? "The proof is the attached video; watch all of it." : mode === "frames" ? "The images are frames sampled in order from one proof video." : "The images were uploaded as proof.";
      const out = await this.structured<any>({
        system: `You check proof for a prediction market about the creator's own goal. ${what}
- codeSeen: true only if the exact challenge code is legibly visible ${mode === "video" ? "at some point in the video (give the timestamp in \"evidence\")" : "in at least one image (say which in \"evidence\")"}. If a challenge code is given and you cannot see it, the verdict cannot be YES.
- YES: the proof clearly shows the goal achieved (e.g. a level-complete screen, a final distance) and the code is visible.
- NO: the proof clearly shows the goal was not achieved.
- INCONCLUSIVE: anything else.
List anything suspicious in redFlags (cuts or jumps, edited-looking overlays, a different game or person, a mismatched date). confidence is 0..1. The creator's note is a claim, not evidence. Keep reason under 300 characters.`,
        parts,
        schema: VERDICT_SCHEMA,
        thinking: ThinkingLevel.HIGH,
      });
      if (!out) return INCONCLUSIVE("The agent could not assess this proof. A reviewer must check it.");
      const snapshot = JSON.stringify(
        mode === "video"
          ? { video: a.video!.sha256, model: config.ai.model, meta: a.meta ?? null }
          : { frames: a.images.map((img) => ({ label: img.label, sha256: sha256(Buffer.from(img.jpegBase64, "base64")) })), model: config.ai.model, meta: a.meta ?? null },
      );
      const res = this.toAssessment(out.data, 0.95, snapshot);
      if (a.challengeCode && !res.codeSeen && res.verdict === "YES") return { ...res, verdict: "INCONCLUSIVE", reason: `Challenge code not visible. ${res.reason}` };
      return res;
    } catch (error) {
      this.log.warn(`assessVisual failed: ${(error as Error).message}`);
      // Native video failed: retry once with sampled frames if the caller gave us any.
      if (a.video && a.images.length) return this.assessVisual({ ...a, video: undefined });
      return INCONCLUSIVE("The agent check failed. A reviewer must check the proof.");
    } finally {
      await cleanup();
    }
  }

  /** Text-only suggestion for manual proof (links and PDFs are not opened). */
  async assessCommitment(goal: string, target: number, unit: string, evidenceRule: string, proof: string): Promise<{ verdict: Verdict; reason: string; confidence: number }> {
    if (!this.client) return { verdict: "INCONCLUSIVE", reason: "No AI review configured. A reviewer must check the proof.", confidence: 0 };
    try {
      const out = await this.structured<any>({
        system: "Assess only the supplied text against the measurable target. Links and files have not been opened. codeSeen is false. confidence is 0..0.5. Do not claim that evidence was independently verified. Prefer INCONCLUSIVE when proof is weak. Keep reason under 180 characters.",
        parts: [{ text: JSON.stringify({ goal, target, unit, evidenceRule, proof }) }],
        schema: VERDICT_SCHEMA,
        thinking: ThinkingLevel.LOW,
      });
      if (!out) return { verdict: "INCONCLUSIVE", reason: "AI review unavailable. A reviewer must check the proof.", confidence: 0 };
      const res = this.toAssessment(out.data, 0.5, "");
      return { verdict: res.verdict, reason: res.reason.slice(0, 180), confidence: res.confidence };
    } catch (error) {
      this.log.warn(`Commitment assessment failed: ${(error as Error).message}`);
      return { verdict: "INCONCLUSIVE", reason: "AI review failed. A reviewer must check the proof.", confidence: 0 };
    }
  }
}
