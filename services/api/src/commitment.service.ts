import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import {
  type CommitmentCategory,
  type CommitmentDraft,
  type CommitmentProofDto,
  type CommitmentCommentDto,
  type CommitmentEvidenceSource,
  TemplateId,
  emptyBook,
  emptyParams,
  marketKey,
  toHex,
  encodeParams,
} from "@backr/shared";
import { AiService } from "./ai.service.js";
import { ChainService } from "./chain.service.js";
import { CommitmentCommentEntity, CommitmentFileEntity, CommitmentProofEntity } from "./entities.js";
import { config } from "./config.js";
import { EngineService, HttpishError } from "./engine.service.js";
import { EventsService } from "./events.service.js";
import { StravaService } from "./strava.service.js";

const categories: CommitmentCategory[] = [
  "Fitness",
  "Learning",
  "Building",
  "Creative",
  "Other",
];
const walletPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface CommitmentInput {
  wallet: string;
  goal: string;
  category: CommitmentCategory;
  target: number;
  unit: string;
  deadline: number;
  evidenceRule: string;
  question: string;
  stake: number;
  evidenceSource?: CommitmentEvidenceSource;
}

@Injectable()
export class CommitmentService {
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

  validate(
    input: Omit<CommitmentInput, "wallet" | "category" | "question" | "stake" | "evidenceSource">,
  ) {
    const goal = String(input.goal ?? "")
      .trim()
      .replace(/\s+/g, " ");
    const unit = String(input.unit ?? "")
      .trim()
      .replace(/\s+/g, " ");
    const evidenceRule = String(input.evidenceRule ?? "").trim();
    const target = Number(input.target);
    const deadline = Number(input.deadline);
    if (goal.length < 12 || goal.length > 180)
      throw new HttpishError(400, "Goal must be 12 to 180 characters");
    if (/\b(suicide|self[- ]harm|kill|assault|injure|terroris\w*|weapon|overdose|diagnos\w*|cancer|pregnan\w*|underage|minor)\b/i.test(goal))
      throw new HttpishError(400, "This goal is outside the supported commitment categories");
    if (!Number.isFinite(target) || target <= 0 || target > 1_000_000)
      throw new HttpishError(
        400,
        "Target must be above zero and at most 1,000,000",
      );
    if (unit.length < 2 || unit.length > 30)
      throw new HttpishError(400, "Unit must be 2 to 30 characters");
    if (
      !Number.isSafeInteger(deadline) ||
      deadline < Date.now() + 60 * 60_000 ||
      deadline > Date.now() + 365 * 24 * 60 * 60_000
    ) {
      throw new HttpishError(
        400,
        "Deadline must be between one hour and one year from now",
      );
    }
    if (evidenceRule.length < 15 || evidenceRule.length > 500)
      throw new HttpishError(
        400,
        "Explain what proof a reviewer should check in 15 to 500 characters",
      );
    return { goal, target, unit, deadline, evidenceRule };
  }

  async draft(
    input: Omit<CommitmentInput, "wallet" | "category" | "question" | "stake" | "evidenceSource">,
  ): Promise<CommitmentDraft> {
    const v = this.validate(input);
    const date = new Date(v.deadline).toLocaleString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "UTC",
    }) + " UTC";
    const fallback = `Will the creator achieve "${v.goal}" by ${date}, with a ${v.unit} total of at least ${v.target}?`;
    const suggested = await this.ai.commitmentQuestion(
      v.goal,
      v.target,
      v.unit,
      v.deadline,
    );
    return {
      ...v,
      question: suggested ?? fallback,
      rules: `YES if a reviewer confirms a ${v.unit} total of at least ${v.target} by ${new Date(v.deadline).toISOString()}. Evidence required: ${v.evidenceRule}. Otherwise NO. If reliable evidence is unavailable, the reviewer may void the market and refund positions.`,
      aiAssisted: !!suggested,
    };
  }

  async create(input: CommitmentInput, signature: string) {
    const v = this.validate(input);
    if (!walletPattern.test(input.wallet))
      throw new HttpishError(400, "Invalid wallet");
    if (!categories.includes(input.category))
      throw new HttpishError(400, "Invalid category");
    const evidenceSource = input.evidenceSource ?? "manual";
    if (!["manual", "strava"].includes(evidenceSource)) throw new HttpishError(400, "Invalid evidence source");
    if (evidenceSource === "strava") {
      if (input.category !== "Fitness" || !["runs", "kilometers"].includes(v.unit.toLowerCase()))
        throw new HttpishError(400, "Strava supports fitness goals measured in runs or kilometers");
      if (!(await this.strava.hasConnection(input.wallet))) throw new HttpishError(409, "Connect Strava before publishing this market");
    }
    const question = String(input.question ?? "")
      .trim()
      .replace(/\s+/g, " ");
    if (
      question.length < 20 ||
      question.length > 220 ||
      !question.endsWith("?")
    )
      throw new HttpishError(
        400,
        "Question must be a yes/no question under 220 characters",
      );
    if (!question.toLowerCase().startsWith("will ") || !question.includes(String(v.target)) || !question.toLowerCase().includes(v.unit.toLowerCase()) || !question.includes(String(new Date(v.deadline).getUTCFullYear())))
      throw new HttpishError(400, "Question must state the target, unit, and deadline year");
    const stake = Number(input.stake);
    if (!Number.isInteger(stake) || stake < 0 || stake > 100_000_000)
      throw new HttpishError(
        400,
        "Stake must be 0 to 100 test USDC in base units",
      );
    if (this.chain.enabled && stake !== 0)
      throw new HttpishError(
        400,
        "On-chain creator stake escrow is not available yet. Set stake to zero.",
      );
    const marketNonce = Number.parseInt(
      createHash("sha256").update(signature).digest("hex").slice(0, 13),
      16,
    );
    const spec = {
      marketNonce,
      templateId: TemplateId.COMMITMENT,
      params: emptyParams(),
    };
    const id = marketKey(spec);
    const rules = `YES if a reviewer confirms a ${v.unit} total of at least ${v.target} by ${new Date(v.deadline).toISOString()}. Evidence required: ${v.evidenceRule}. Otherwise NO. If reliable evidence is unavailable, the reviewer may void the market and refund positions.`;
    return this.engine.withLock(async () => {
      if (await this.engine.markets.existsBy({ id }))
        throw new HttpishError(
          409,
          "This signed commitment was already created",
        );
      const w = await this.engine.wallet(input.wallet);
      if (!this.chain.enabled && w.balance < stake)
        throw new HttpishError(402, "Insufficient test USDC for creator stake");
      if (!this.chain.enabled && stake < 1_000_000)
        throw new HttpishError(400, "Creator stake must be at least 1 test USDC");
      if (!this.chain.enabled && stake > Math.floor(w.balance / 4))
        throw new HttpishError(400, "Creator stake cannot exceed 25% of the wallet balance");
      const now = Date.now();
      const m = this.engine.markets.create({
        id,
        marketNonce,
        templateId: TemplateId.COMMITMENT,
        paramsHex: toHex(encodeParams(spec.params)),
        question,
        window: `By ${new Date(v.deadline).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}`,
        rules,
        closeAt: v.deadline,
        chainCloseTs: Math.ceil(v.deadline / 1000),
        fairTick: 50,
        commentary:
          "Opening reference price: 50¢. Batch auctions set the traded price.",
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
        evidenceSource,
        evidenceSyncedAt: null,
        stravaEvidence: null,
        creatorStake: stake,
        stakeSettled: false,
        reviewStatus: "tracking",
        aiVerdict: null,
        aiReason: null,
        aiConfidence: null,
        disputeBy: null,
        disputeReason: null,
        disputeBond: 0,
      });
      if (stake)
        await this.engine.wallets.decrement(
          { wallet: input.wallet },
          "balance",
          stake,
        );
      await this.engine.markets.save(m);
      await this.engine.addActivity(
        "market_new",
        `New commitment: ${question}`,
        { marketId: id, wallet: input.wallet },
      );
      this.events.emit({ type: "market", marketId: id });
      this.events.publish({ type: "market_new", marketId: id, marketNonce });
      return this.engine.marketDto(m);
    });
  }

  async listProofs(marketId: string): Promise<CommitmentProofDto[]> {
    if (
      !(await this.engine.markets.existsBy({
        id: marketId,
        templateId: TemplateId.COMMITMENT,
      }))
    )
      throw new HttpishError(404, "Commitment not found");
    return this.proofs.find({
      where: { marketId },
      order: { createdAt: "DESC" },
      take: 100,
    });
  }

  async listComments(marketId: string): Promise<CommitmentCommentDto[]> {
    if (!(await this.engine.markets.existsBy({ id: marketId, templateId: TemplateId.COMMITMENT })))
      throw new HttpishError(404, "Commitment not found");
    return this.comments.find({ where: { marketId }, order: { createdAt: "DESC" }, take: 100 });
  }

  async submitComment(marketId: string, wallet: string, text: string, signature: string): Promise<CommitmentCommentDto> {
    const clean = String(text ?? "").trim().replace(/\s+/g, " ");
    if (clean.length < 3 || clean.length > 280) throw new HttpishError(400, "Comment must be 3 to 280 characters");
    const id = createHash("sha256").update(signature).digest("hex");
    return this.engine.withLock(async () => {
      if (!(await this.engine.markets.existsBy({ id: marketId, templateId: TemplateId.COMMITMENT })))
        throw new HttpishError(404, "Commitment not found");
      if (await this.comments.existsBy({ id })) throw new HttpishError(409, "This signed comment was already posted");
      const row = await this.comments.save(this.comments.create({ id, marketId, wallet, text: clean, createdAt: Date.now() }));
      this.events.emit({ type: "market", marketId });
      return row;
    });
  }

  async submitProof(
    input: {
      marketId: string;
      wallet: string;
      value: number;
      note: string;
      evidenceUrl: string | null;
    },
    signature: string,
  ) {
    const value = Number(input.value);
    const note = String(input.note ?? "").trim();
    const evidenceUrl = input.evidenceUrl
      ? String(input.evidenceUrl).trim()
      : null;
    if (!Number.isFinite(value) || value < 0 || value > 1_000_000)
      throw new HttpishError(400, "Progress must be 0 to 1,000,000");
    if (note.length < 10 || note.length > 1000)
      throw new HttpishError(400, "Proof note must be 10 to 1,000 characters");
    if (
      evidenceUrl &&
      (evidenceUrl.length > 500 || !(/^https:\/\//i.test(evidenceUrl) || /^\/api\/proof-files\/[a-f0-9]{64}$/.test(evidenceUrl)))
    )
      throw new HttpishError(
        400,
        "Proof link must be an HTTPS URL or an uploaded file",
      );
    return this.engine.withLock(async () => {
      const m = await this.engine.markets.findOneBy({ id: input.marketId });
      if (!m || m.templateId !== TemplateId.COMMITMENT)
        throw new HttpishError(404, "Commitment not found");
      if (m.creator !== input.wallet)
        throw new HttpishError(
          403,
          "Only the creator can submit progress or proof",
        );
      if (
        ["result_proposed", "finalized", "voided", "expired"].includes(m.status)
      )
        throw new HttpishError(409, "This commitment no longer accepts proof");
      const id = createHash("sha256").update(signature).digest("hex");
      if (await this.proofs.existsBy({ id }))
        throw new HttpishError(409, "This signed proof was already submitted");
      const row = this.proofs.create({
        id,
        marketId: m.id,
        wallet: input.wallet,
        value,
        note,
        evidenceUrl,
        source: "manual",
        createdAt: Date.now(),
      });
      await this.proofs.save(row);
      if (m.evidenceSource !== "strava") m.progress = value;
      if (m.status === "closed") {
        const assessment = await this.ai.assessCommitment(
          m.goal!,
          m.target!,
          m.unit!,
          m.evidenceRule!,
          `${value} ${m.unit}. ${note}. Link: ${evidenceUrl ?? "none"}`,
        );
        m.aiVerdict = assessment.verdict;
        m.aiReason = assessment.reason;
        m.aiConfidence = assessment.confidence;
        m.reviewStatus = "under_review";
      }
      await this.engine.markets.save(m);
      await this.engine.addActivity(
        "market_new",
        `Progress reported: ${value} ${m.unit}. ${note.slice(0, 100)}`,
        { marketId: m.id, wallet: input.wallet },
      );
      this.events.emit({ type: "market", marketId: m.id });
      return row;
    });
  }

  private proofMime(bytes: Buffer): CommitmentFileEntity["mime"] {
    if (bytes.length < 8 || bytes.length > 2 * 1024 * 1024) throw new HttpishError(400, "Proof file must be 2 MB or smaller");
    if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf";
    throw new HttpishError(400, "Proof file must be a PNG, JPEG, or PDF");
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
