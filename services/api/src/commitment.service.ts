import { createHash, randomInt } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import {
  COMMITMENT_CATEGORIES,
  type CommitmentCreateFields,
  type CommitmentDraft,
  type CommitmentProofDto,
  type CommitmentCommentDto,
  type CommitmentEvidenceSource,
  type MarketGeneration,
  TemplateId,
  emptyBook,
  emptyParams,
  marketKey,
  toHex,
  encodeParams,
} from "@backr/shared";
import { AiService } from "./ai.service.js";
import { ChainService } from "./chain.service.js";
import { CommitmentCommentEntity, CommitmentFileEntity, CommitmentProofEntity, type ProofMime } from "./entities.js";
import { config } from "./config.js";
import { EngineService, HttpishError } from "./engine.service.js";
import { EventsService } from "./events.service.js";
import { StravaService } from "./strava.service.js";

const walletPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const codePattern = /^BKR-[A-HJ-NP-Z2-9]{5}$/;
const SOURCES: CommitmentEvidenceSource[] = ["manual", "strava", "video", "webpage"];
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const DAY = 24 * 60 * 60_000;

export interface CommitmentInput extends CommitmentCreateFields {
  wallet: string;
  /** Solana mode: the prepared stake transfer and the creator's co-signed copy of it. */
  stakeIntentId?: string;
  stakeTx?: string;
}

const STAKE_INTENT_TTL = 5 * 60_000;

/** Short code without look-alike characters (no I, O, 0, 1). */
export function newChallengeCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "BKR-";
  for (let i = 0; i < 5; i++) code += alphabet[randomInt(alphabet.length)];
  return code;
}

const httpsUrl = (v: unknown, field: string): string | null => {
  if (v == null || v === "") return null;
  const s = String(v).trim();
  if (s.length > 500 || !/^https:\/\/[^\s]+$/i.test(s)) throw new HttpishError(400, `${field} must be an HTTPS link`);
  return s;
};

function utcDate(ms: number) {
  return new Date(ms).toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }) + " UTC";
}

function rulesFor(v: { target: number; unit: string; deadline: number; resolveBy: number; evidenceRule: string; evidenceSource: CommitmentEvidenceSource; resolutionUrl: string | null; resolutionCriteria: string | null; challengeCode: string | null }) {
  const close = new Date(v.deadline).toISOString();
  const by = new Date(v.resolveBy).toISOString();
  if (v.evidenceSource === "webpage") {
    return `Trading closes ${close}. YES if ${v.resolutionUrl ?? "the results page"} shows: ${v.resolutionCriteria ?? v.evidenceRule} by ${by}. Otherwise NO. The Backr agent reads the page and proposes the result; traders can dispute it. If the page cannot be checked, a reviewer may void the market and refund positions.`;
  }
  if (v.evidenceSource === "video") {
    return `YES if a video uploaded by ${by} shows a ${v.unit} total of at least ${v.target} achieved by ${close}, with challenge code ${v.challengeCode ?? "(shown on the market)"} visible. Evidence required: ${v.evidenceRule}. Otherwise NO. The Backr agent checks the video and a reviewer confirms the result; traders can dispute it.`;
  }
  return `YES if a reviewer confirms a ${v.unit} total of at least ${v.target} by ${close}. Evidence required: ${v.evidenceRule}. Otherwise NO. If reliable evidence is unavailable, the reviewer may void the market and refund positions.`;
}

@Injectable()
export class CommitmentService {
  private readonly stakeIntents = new Map<string, { wallet: string; amount: number; messageBase64: string; expires: number }>();

  constructor(
    @InjectRepository(CommitmentProofEntity)
    readonly proofs: Repository<CommitmentProofEntity>,
    @InjectRepository(CommitmentCommentEntity)
    readonly comments: Repository<CommitmentCommentEntity>,
    @InjectRepository(CommitmentFileEntity)
    readonly files: Repository<CommitmentFileEntity>,
    private readonly engine: EngineService,
    private readonly chain: ChainService,
    private readonly events: EventsService,
    private readonly ai: AiService,
    private readonly strava: StravaService,
  ) {}

  validate(input: Pick<CommitmentCreateFields, "goal" | "target" | "unit" | "deadline" | "evidenceRule">) {
    const goal = String(input.goal ?? "").trim().replace(/\s+/g, " ");
    const unit = String(input.unit ?? "").trim().replace(/\s+/g, " ");
    const evidenceRule = String(input.evidenceRule ?? "").trim();
    const target = Number(input.target);
    const deadline = Number(input.deadline);
    if (goal.length < 12 || goal.length > 180) throw new HttpishError(400, "Goal must be 12 to 180 characters");
    if (/\b(suicide|self[- ]harm|kill|assault|injure|terroris\w*|weapon|overdose|diagnos\w*|cancer|pregnan\w*|underage|minor)\b/i.test(goal))
      throw new HttpishError(400, "This goal is outside the supported commitment categories");
    if (!Number.isFinite(target) || target <= 0 || target > 1_000_000) throw new HttpishError(400, "Target must be above zero and at most 1,000,000");
    if (unit.length < 2 || unit.length > 30) throw new HttpishError(400, "Unit must be 2 to 30 characters");
    const minSecs = config.minDeadlineSecs;
    if (!Number.isSafeInteger(deadline) || deadline < Date.now() + minSecs * 1000 || deadline > Date.now() + 365 * DAY) {
      const min = minSecs >= 3600 ? `${Math.round(minSecs / 3600)} hour${minSecs >= 7200 ? "s" : ""}` : `${Math.round(minSecs / 60)} minutes`;
      throw new HttpishError(400, `Trading close must be between ${min} and one year from now`);
    }
    if (evidenceRule.length < 15 || evidenceRule.length > 500) throw new HttpishError(400, "Explain what proof a reviewer should check in 15 to 500 characters");
    return { goal, target, unit, deadline, evidenceRule };
  }

  /** Extra fields for agent-checked markets. */
  private validateResolution(input: Partial<CommitmentCreateFields>, deadline: number) {
    const evidenceSource = input.evidenceSource ?? "manual";
    if (!SOURCES.includes(evidenceSource)) throw new HttpishError(400, "Invalid evidence source");
    const marketClass = input.marketClass === 2 ? 2 : 1;
    const resolveBy = input.resolveBy == null ? deadline : Number(input.resolveBy);
    if (!Number.isSafeInteger(resolveBy) || resolveBy < deadline || resolveBy > deadline + 60 * DAY)
      throw new HttpishError(400, "The results date must be on or after trading close and within 60 days of it");
    const resolutionUrl = httpsUrl(input.resolutionUrl, "Results page");
    const entityUrl = httpsUrl(input.entityUrl, "Your entry page");
    const resolutionCriteria = input.resolutionCriteria ? String(input.resolutionCriteria).trim() : null;
    if (evidenceSource === "webpage") {
      if (!resolutionUrl) throw new HttpishError(400, "Results-page markets need the HTTPS link where results will be published");
      if (!resolutionCriteria || resolutionCriteria.length < 10 || resolutionCriteria.length > 300) throw new HttpishError(400, "Say what must appear on the results page in 10 to 300 characters");
    }
    if (resolutionCriteria && resolutionCriteria.length > 300) throw new HttpishError(400, "Results criteria must be at most 300 characters");
    return { evidenceSource, marketClass: marketClass as 1 | 2, resolveBy, resolutionUrl, resolutionCriteria, entityUrl };
  }

  private validateQuestion(raw: string, deadline: number) {
    const question = String(raw ?? "").trim().replace(/\s+/g, " ");
    if (question.length < 20 || question.length > 220 || !question.endsWith("?")) throw new HttpishError(400, "Question must be a yes/no question under 220 characters");
    if (!question.toLowerCase().startsWith("will ") || !question.includes(String(new Date(deadline).getUTCFullYear())))
      throw new HttpishError(400, "Question must start with \"Will\" and state the deadline year");
    return question;
  }

  private async freshCode(): Promise<string> {
    for (let i = 0; i < 5; i++) {
      const code = newChallengeCode();
      if (!(await this.engine.markets.existsBy({ challengeCode: code }))) return code;
    }
    throw new HttpishError(500, "Could not allocate a challenge code");
  }

  /** Manual form: structure the fields into a question. */
  async draft(input: Pick<CommitmentCreateFields, "goal" | "target" | "unit" | "deadline" | "evidenceRule">): Promise<CommitmentDraft> {
    const v = this.validate(input);
    const fallback = `Will the creator reach ${v.target} ${v.unit} (${v.goal.replace(/[.?!]+$/, "")}) by ${utcDate(v.deadline)}?`;
    const suggested = await this.ai.commitmentQuestion(v.goal, v.target, v.unit, v.deadline);
    const question = suggested ?? (fallback.length <= 220 ? fallback : `Will the creator reach ${v.target} ${v.unit} by ${utcDate(v.deadline)}?`);
    const challengeCode = await this.freshCode();
    return {
      ...v,
      question,
      rules: rulesFor({ ...v, resolveBy: v.deadline, evidenceSource: "manual", resolutionUrl: null, resolutionCriteria: null, challengeCode }),
      aiAssisted: !!suggested,
      challengeCode,
    };
  }

  /** Natural-language create: the agent drafts the whole market; the creator reviews and edits it. */
  async generate(prompt: string, timeZone: string, previous: CommitmentDraft | null): Promise<MarketGeneration> {
    const text = String(prompt ?? "").trim();
    if (text.length < 5 || text.length > 600) throw new HttpishError(400, "Describe your challenge in 5 to 600 characters");
    const tz = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(timeZone ?? "") ? timeZone : "UTC";
    const now = Date.now();
    const res = await this.ai.generateMarket(text, { now, timeZone: tz, minCloseAt: now + config.minDeadlineSecs * 1000 + 60_000, previous });
    if (!res.ok) return { ok: false, reason: res.reason };
    const g = res.market;
    try {
      const v = this.validate({ goal: g.goal, target: g.target, unit: g.unit, deadline: g.closeAt, evidenceRule: g.evidenceRule });
      const r = this.validateResolution(g, v.deadline);
      const question = this.validateQuestion(g.question, v.deadline);
      const challengeCode = previous?.challengeCode && codePattern.test(previous.challengeCode) ? previous.challengeCode : await this.freshCode();
      return {
        ok: true,
        draft: {
          ...v,
          ...r,
          category: g.category,
          question,
          challengeCode,
          suggestedStake: Math.max(g.suggestedStake, config.minCreatorStake),
          note: g.note,
          rules: rulesFor({ ...v, ...r, challengeCode }),
          aiAssisted: true,
        },
      };
    } catch (e) {
      if (e instanceof HttpishError) return { ok: false, reason: `${e.message}. Try adding that detail to your description.` };
      throw e;
    }
  }

  /**
   * Solana mode: prepare the transfer of the creator stake into the keeper-held escrow. The creator
   * co-signs it and sends it back with the create request; nothing moves until the market is valid.
   */
  async prepareStake(wallet: string, amount: number): Promise<{ mode: "sim" } | { mode: "solana"; intentId: string; tx: string; escrow: string }> {
    if (!this.chain.enabled) return { mode: "sim" };
    if (!walletPattern.test(wallet)) throw new HttpishError(400, "Invalid wallet");
    await this.checkStake(wallet, amount);
    const tx = await this.chain.prepareStakeTx(wallet, amount);
    const intentId = createHash("sha256").update(`${wallet}:${amount}:${tx.messageBase64}`).digest("hex").slice(0, 32);
    const now = Date.now();
    for (const [k, v] of this.stakeIntents) if (v.expires < now) this.stakeIntents.delete(k);
    this.stakeIntents.set(intentId, { wallet, amount, messageBase64: tx.messageBase64, expires: now + STAKE_INTENT_TTL });
    return { mode: "solana", intentId, tx: tx.txBase64, escrow: this.chain.stakeEscrow! };
  }

  private async checkStake(wallet: string, stake: number) {
    if (!Number.isInteger(stake) || stake < 0 || stake > 100_000_000) throw new HttpishError(400, "Stake must be 0 to 100 test USDC in base units");
    if (stake < config.minCreatorStake) throw new HttpishError(400, `Creator stake must be at least ${config.minCreatorStake / 1e6} test USDC`);
    const balance = this.chain.enabled ? await this.chain.usdcBalance(wallet) : (await this.engine.wallet(wallet)).balance;
    if (balance < stake) throw new HttpishError(402, "Insufficient test USDC for creator stake");
    if (stake > Math.floor(balance / 4)) throw new HttpishError(400, "Creator stake cannot exceed 25% of the wallet balance");
  }

  async create(input: CommitmentInput, signature: string) {
    const v = this.validate(input);
    if (!walletPattern.test(input.wallet)) throw new HttpishError(400, "Invalid wallet");
    if (!COMMITMENT_CATEGORIES.includes(input.category)) throw new HttpishError(400, "Invalid category");
    const r = this.validateResolution(input, v.deadline);
    if (r.evidenceSource === "strava") {
      if (input.category !== "Fitness" || !["runs", "kilometers"].includes(v.unit.toLowerCase()))
        throw new HttpishError(400, "Strava supports fitness goals measured in runs or kilometers");
      if (!(await this.strava.hasConnection(input.wallet))) throw new HttpishError(409, "Connect Strava before publishing this market");
    }
    const question = this.validateQuestion(input.question, v.deadline);
    const challengeCode = input.challengeCode ? String(input.challengeCode) : null;
    if (challengeCode && !codePattern.test(challengeCode)) throw new HttpishError(400, "Invalid challenge code");
    if ((r.evidenceSource === "video" || r.evidenceSource === "webpage") && !challengeCode) throw new HttpishError(400, "Agent-checked markets need a challenge code; generate the market again");
    if (challengeCode && (await this.engine.markets.existsBy({ challengeCode }))) throw new HttpishError(409, "This challenge code is already used; generate the market again");
    if (r.evidenceSource === "webpage" && !r.entityUrl) throw new HttpishError(400, "Add the link to your entry (submission page, repo or profile) so the code can prove it is yours");
    if (r.evidenceSource === "webpage" && !(await this.ai.pageHasCode(r.entityUrl!, challengeCode!)))
      throw new HttpishError(409, `Add the code ${challengeCode} to ${r.entityUrl} so we can confirm the entry is yours, then publish again`);

    const stake = Number(input.stake);
    if (!Number.isInteger(stake) || stake < 0 || stake > 100_000_000) throw new HttpishError(400, "Stake must be 0 to 100 test USDC in base units");
    let stakeSig: string | null = null;
    if (this.chain.enabled) {
      // Move the stake into escrow before the market exists; refund it if creation then fails.
      await this.checkStake(input.wallet, stake);
      const intent = input.stakeIntentId ? this.stakeIntents.get(input.stakeIntentId) : undefined;
      if (!intent || intent.expires < Date.now() || !input.stakeTx) throw new HttpishError(400, "Sign the stake transfer again; the prepared one expired");
      if (intent.wallet !== input.wallet || intent.amount !== stake) throw new HttpishError(400, "The signed stake transfer does not match this market");
      this.stakeIntents.delete(input.stakeIntentId!);
      try {
        stakeSig = await this.chain.submitSignedTx(input.stakeTx, intent.messageBase64);
      } catch (e) {
        throw new HttpishError(400, `Stake transfer failed: ${(e as Error).message.slice(0, 200)}`);
      }
    }
    const marketNonce = Number.parseInt(createHash("sha256").update(signature).digest("hex").slice(0, 13), 16);
    const spec = { marketNonce, templateId: TemplateId.COMMITMENT, params: emptyParams() };
    const id = marketKey(spec);
    const created = this.engine.withLock(async () => {
      if (await this.engine.markets.existsBy({ id })) throw new HttpishError(409, "This signed commitment was already created");
      if (!this.chain.enabled) await this.checkStake(input.wallet, stake);
      const now = Date.now();
      const m = this.engine.markets.create({
        id,
        marketNonce,
        templateId: TemplateId.COMMITMENT,
        paramsHex: toHex(encodeParams(spec.params)),
        question,
        window: `By ${new Date(v.deadline).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}`,
        rules: rulesFor({ ...v, ...r, challengeCode }),
        closeAt: v.deadline,
        chainCloseTs: Math.ceil(v.deadline / 1000),
        fairTick: 50,
        commentary: "Opening reference price: 50¢. Batch auctions set the traded price.",
        status: "proposed",
        onchain: false,
        address: this.chain.marketAddress(id),
        currentRound: 0,
        roundStartAt: null,
        roundEndsAt: null,
        roundOrders: 0,
        lastPrice: null,
        yesBook: emptyBook(),
        noBook: emptyBook(),
        matchedVolume: 0,
        vault: 0,
        outcome: null,
        resolutionReason: null,
        evidenceHash: null,
        closedAt: null,
        proposedAt: null,
        finalizeAt: null,
        voidPool: 0,
        voidBasis: 0,
        totalCostBasis: 0,
        telegram: {},
        createdAt: now,
        creator: input.wallet,
        category: input.category,
        goal: v.goal,
        target: v.target,
        unit: v.unit,
        progress: 0,
        evidenceRule: v.evidenceRule,
        evidenceSource: r.evidenceSource,
        evidenceSyncedAt: null,
        stravaEvidence: null,
        creatorStake: stake,
        stakeSettled: false,
        reviewStatus: "tracking",
        aiVerdict: null,
        aiReason: null,
        aiConfidence: null,
        aiEvidence: null,
        marketClass: r.marketClass,
        resolveBy: r.resolveBy,
        resolutionUrl: r.resolutionUrl,
        resolutionCriteria: r.resolutionCriteria,
        entityUrl: r.entityUrl,
        challengeCode,
        resolveCheckedAt: null,
        disputeBy: null,
        disputeReason: null,
        disputeBond: 0,
      });
      if (stake && !this.chain.enabled) await this.engine.wallets.decrement({ wallet: input.wallet }, "balance", stake);
      await this.engine.markets.save(m);
      await this.engine.addActivity("market_new", `New commitment: ${question}`, { marketId: id, wallet: input.wallet });
      if (stakeSig) await this.engine.addActivity("market_new", `Creator stake of ${(stake / 1e6).toFixed(2)} test USDC held in escrow (${stakeSig.slice(0, 12)}…)`, { marketId: id, wallet: input.wallet });
      this.events.emit({ type: "market", marketId: id });
      this.events.publish({ type: "market_new", marketId: id, marketNonce });
      return this.engine.marketDto(m);
    });
    if (!stakeSig) return created;
    try {
      return await created;
    } catch (e) {
      await this.chain.settleStake(input.wallet, stake, false, "refund stake after failed create").catch(() => undefined);
      throw e;
    }
  }

  async listProofs(marketId: string): Promise<CommitmentProofDto[]> {
    if (!(await this.engine.markets.existsBy({ id: marketId, templateId: TemplateId.COMMITMENT }))) throw new HttpishError(404, "Commitment not found");
    return this.proofs.find({ where: { marketId }, order: { createdAt: "DESC" }, take: 100 });
  }

  async listComments(marketId: string): Promise<CommitmentCommentDto[]> {
    if (!(await this.engine.markets.existsBy({ id: marketId, templateId: TemplateId.COMMITMENT }))) throw new HttpishError(404, "Commitment not found");
    return this.comments.find({ where: { marketId }, order: { createdAt: "DESC" }, take: 100 });
  }

  async submitComment(marketId: string, wallet: string, text: string, signature: string): Promise<CommitmentCommentDto> {
    const clean = String(text ?? "").trim().replace(/\s+/g, " ");
    if (clean.length < 3 || clean.length > 280) throw new HttpishError(400, "Comment must be 3 to 280 characters");
    const id = createHash("sha256").update(signature).digest("hex");
    return this.engine.withLock(async () => {
      if (!(await this.engine.markets.existsBy({ id: marketId, templateId: TemplateId.COMMITMENT }))) throw new HttpishError(404, "Commitment not found");
      if (await this.comments.existsBy({ id })) throw new HttpishError(409, "This signed comment was already posted");
      const row = await this.comments.save(this.comments.create({ id, marketId, wallet, text: clean, createdAt: Date.now() }));
      this.events.emit({ type: "market", marketId });
      return row;
    });
  }

  async submitProof(input: { marketId: string; wallet: string; value: number; note: string; evidenceUrl: string | null }, signature: string) {
    const value = Number(input.value);
    const note = String(input.note ?? "").trim();
    const evidenceUrl = input.evidenceUrl ? String(input.evidenceUrl).trim() : null;
    if (!Number.isFinite(value) || value < 0 || value > 1_000_000) throw new HttpishError(400, "Progress must be 0 to 1,000,000");
    if (note.length < 10 || note.length > 1000) throw new HttpishError(400, "Proof note must be 10 to 1,000 characters");
    if (evidenceUrl && (evidenceUrl.length > 500 || !(/^https:\/\//i.test(evidenceUrl) || /^\/api\/proof-files\/[a-f0-9]{64}$/.test(evidenceUrl))))
      throw new HttpishError(400, "Proof link must be an HTTPS URL or an uploaded file");
    return this.engine.withLock(async () => {
      const m = await this.engine.markets.findOneBy({ id: input.marketId });
      if (!m || m.templateId !== TemplateId.COMMITMENT) throw new HttpishError(404, "Commitment not found");
      if (m.creator !== input.wallet) throw new HttpishError(403, "Only the creator can submit progress or proof");
      if (["result_proposed", "finalized", "voided", "expired"].includes(m.status)) throw new HttpishError(409, "This commitment no longer accepts proof");
      if (m.status === "closed" && m.reviewStatus === "disputed") throw new HttpishError(409, "This commitment no longer accepts proof");
      const id = createHash("sha256").update(signature).digest("hex");
      if (await this.proofs.existsBy({ id })) throw new HttpishError(409, "This signed proof was already submitted");
      const row = this.proofs.create({ id, marketId: m.id, wallet: input.wallet, value, note, evidenceUrl, source: "manual", createdAt: Date.now() });
      await this.proofs.save(row);
      if (m.evidenceSource !== "strava") m.progress = value;
      if (m.status === "closed") {
        if (m.evidenceSource === "strava") {
          const assessment = await this.ai.assessCommitment(m.goal!, m.target!, m.unit!, m.evidenceRule!, `${value} ${m.unit}. ${note}. Link: ${evidenceUrl ?? "none"}`);
          m.aiVerdict = assessment.verdict;
          m.aiReason = assessment.reason;
          m.aiConfidence = assessment.confidence;
          m.reviewStatus = "under_review";
        } else if (m.evidenceSource !== "webpage") {
          // New proof after close: the resolver agent checks it again.
          m.reviewStatus = "resolving";
          m.resolveCheckedAt = null;
        }
      }
      await this.engine.markets.save(m);
      await this.engine.addActivity("market_new", `Progress reported: ${value} ${m.unit}. ${note.slice(0, 100)}`, { marketId: m.id, wallet: input.wallet });
      this.events.emit({ type: "market", marketId: m.id });
      return row;
    });
  }

  proofMime(bytes: Buffer): ProofMime {
    if (bytes.length < 12) throw new HttpishError(400, "Proof file is empty");
    let mime: ProofMime | null = null;
    if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) mime = "image/png";
    else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) mime = "image/jpeg";
    else if (bytes.subarray(0, 5).toString("ascii") === "%PDF-") mime = "application/pdf";
    else if (bytes.subarray(4, 8).toString("ascii") === "ftyp") mime = bytes.subarray(8, 12).toString("ascii") === "qt  " ? "video/quicktime" : "video/mp4";
    else if (bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) mime = "video/webm";
    if (!mime) throw new HttpishError(400, "Proof file must be a PNG, JPEG, PDF, MP4, MOV, or WebM");
    if (mime.startsWith("video/") ? bytes.length > MAX_VIDEO_BYTES : bytes.length > MAX_IMAGE_BYTES)
      throw new HttpishError(400, mime.startsWith("video/") ? "Videos must be 100 MB or smaller" : "Images and PDFs must be 2 MB or smaller");
    return mime;
  }

  async uploadProof(input: { marketId: string; wallet: string; value: number; note: string }, signature: string, bytes: Buffer) {
    const mime = this.proofMime(bytes);
    const id = createHash("sha256").update(signature).digest("hex");
    const path = join(config.proofDir, id);
    await mkdir(config.proofDir, { recursive: true });
    try {
      await writeFile(path, bytes, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new HttpishError(409, "This signed proof was already uploaded");
      throw error;
    }
    try {
      await this.files.save(this.files.create({ id, marketId: input.marketId, wallet: input.wallet, mime, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), createdAt: Date.now() }));
      return await this.submitProof({ ...input, evidenceUrl: `/api/proof-files/${id}` }, signature);
    } catch (error) {
      await this.files.delete({ id });
      await rm(path, { force: true });
      throw error;
    }
  }

  async proofFile(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new HttpishError(404, "Proof file not found");
    const metadata = await this.files.findOneBy({ id });
    if (!metadata) throw new HttpishError(404, "Proof file not found");
    try {
      return { bytes: await readFile(join(config.proofDir, id)), mime: metadata.mime };
    } catch {
      throw new HttpishError(404, "Proof file not found");
    }
  }
}
