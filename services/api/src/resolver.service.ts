/**
 * Resolver agent. After trading closes it gathers evidence for each commitment market and, when it is
 * confident, proposes the result itself (the dispute window and human review still apply):
 *  - webpage: reads the public results page until the result appears or `resolveBy` passes
 *  - video:   samples frames from the creator's video and checks the goal and the challenge code
 *  - manual:  suggests a verdict (images via vision, text otherwise) but leaves the decision to a reviewer
 * AI calls run outside the engine lock so trading never waits on them.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, type Repository } from "typeorm";
import { TemplateId } from "@backr/shared";
import { AiService, type Assessment } from "./ai.service.js";
import { config } from "./config.js";
import { EngineService } from "./engine.service.js";
import { CommitmentFileEntity, CommitmentProofEntity, type MarketEntity } from "./entities.js";
import { EventsService } from "./events.service.js";
import { extractFrames } from "./video.js";
import { readFile } from "node:fs/promises";

type Decision = { kind: "propose"; outcome: "YES" | "NO"; reason: string } | { kind: "review" } | { kind: "wait" };

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const fileIdOf = (url: string | null) => url?.match(/^\/api\/proof-files\/([a-f0-9]{64})$/)?.[1] ?? null;

@Injectable()
export class ResolverService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("Resolver");
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly engine: EngineService,
    private readonly ai: AiService,
    private readonly events: EventsService,
    @InjectRepository(CommitmentProofEntity) private readonly proofs: Repository<CommitmentProofEntity>,
    @InjectRepository(CommitmentFileEntity) private readonly files: Repository<CommitmentFileEntity>,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), 5000);
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const now = Date.now();
      const due = await this.engine.markets.find({
        where: { templateId: TemplateId.COMMITMENT, status: "closed", reviewStatus: In(["resolving", "awaiting_proof"]) },
      });
      for (const m of due) {
        try {
          if (m.reviewStatus === "awaiting_proof") {
            // No proof by the results deadline: the agent proposes NO for agent-checked markets.
            if (m.evidenceSource === "video" && now >= (m.resolveBy ?? m.closeAt)) {
              await this.apply(m.id, null, { kind: "propose", outcome: "NO", reason: "No video proof was submitted before the results deadline." });
            }
            continue;
          }
          if (m.evidenceSource === "webpage" && m.resolveCheckedAt && now - m.resolveCheckedAt < config.ai.recheckSecs * 1000) continue;
          const { assessment, decision } = await this.assess(m, now);
          await this.apply(m.id, assessment, decision);
        } catch (e) {
          this.log.error(`resolve ${m.id}: ${(e as Error).message}`);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private confident(a: Assessment) {
    return a.confidence >= config.ai.autoResolveConfidence;
  }

  private async assess(m: MarketEntity, now: number): Promise<{ assessment: Assessment; decision: Decision }> {
    const afterResolveBy = now >= (m.resolveBy ?? m.closeAt);
    if (m.evidenceSource === "webpage") {
      if (!m.resolutionUrl || !m.resolutionCriteria) {
        return { assessment: { verdict: "INCONCLUSIVE", reason: "No results page was set for this market.", confidence: 0, evidence: "", codeSeen: false, snapshot: "" }, decision: { kind: "review" } };
      }
      const a = await this.ai.assessWebpage({ url: m.resolutionUrl, criteria: m.resolutionCriteria, goal: m.goal ?? m.question, afterResolveBy });
      if (a.verdict === "YES" && this.confident(a)) return { assessment: a, decision: { kind: "propose", outcome: "YES", reason: a.reason } };
      if (a.verdict === "NO" && this.confident(a) && afterResolveBy) return { assessment: a, decision: { kind: "propose", outcome: "NO", reason: a.reason } };
      return { assessment: a, decision: afterResolveBy ? { kind: "review" } : { kind: "wait" } };
    }

    const proofs = await this.proofs.find({ where: { marketId: m.id }, order: { createdAt: "DESC" }, take: 20 });
    const withFiles = await Promise.all(proofs.map(async (p) => ({ p, file: fileIdOf(p.evidenceUrl) ? await this.files.findOneBy({ id: fileIdOf(p.evidenceUrl)! }) : null })));
    const video = withFiles.find((x) => x.file?.mime.startsWith("video/"));
    const images = withFiles.filter((x) => x.file?.mime === "image/png" || x.file?.mime === "image/jpeg").slice(0, 6);
    const base = { goal: m.goal ?? m.question, target: m.target ?? 1, unit: m.unit ?? "", evidenceRule: m.evidenceRule ?? "", challengeCode: m.challengeCode };

    let a: Assessment;
    if (video) {
      const path = join(config.proofDir, video.file!.id);
      // Gemini watches the video itself; sampled frames are only the fallback (and give us metadata).
      const vf = await extractFrames(path).catch((e: Error) => {
        this.log.warn(`frame extraction failed for ${m.id}: ${e.message}`);
        return null;
      });
      a = await this.ai.assessVisual({
        ...base,
        kind: "video",
        note: video.p.note,
        video: { path, mimeType: video.file!.mime, sha256: video.file!.sha256 },
        images: (vf?.frames ?? []).map((f, i) => ({ jpegBase64: f.jpegBase64, label: `Frame ${i + 1} at ${f.atSecs}s` })),
        meta: `${vf ? `duration ${vf.durationSecs.toFixed(1)}s; container creation time ${vf.createdAt ?? "absent"}; ` : ""}uploaded ${new Date(video.p.createdAt).toISOString()}; market published ${new Date(m.createdAt).toISOString()}`,
      });
      a = { ...a, snapshot: JSON.stringify({ videoSha256: video.file!.sha256, check: JSON.parse(a.snapshot || "{}") }) };
    } else if (images.length) {
      const imgs = await Promise.all(
        images.map(async (x, i) => ({ jpegBase64: (await readFile(join(config.proofDir, x.file!.id))).toString("base64"), mediaType: x.file!.mime as "image/png" | "image/jpeg", label: `Image ${i + 1}: ${x.p.note.slice(0, 120)}` })),
      );
      a = await this.ai.assessVisual({ ...base, kind: "images", note: images[0]!.p.note, images: imgs });
    } else if (proofs[0]) {
      const p = proofs[0];
      const t = await this.ai.assessCommitment(base.goal, base.target, base.unit, base.evidenceRule, `${p.value} ${base.unit}. ${p.note}. Link: ${p.evidenceUrl ?? "none"}`);
      a = { ...t, evidence: "", codeSeen: false, snapshot: "" };
    } else {
      return { assessment: { verdict: "INCONCLUSIVE", reason: "No proof submitted.", confidence: 0, evidence: "", codeSeen: false, snapshot: "" }, decision: { kind: "review" } };
    }

    // Only AI-checked video markets settle without a reviewer; manual proof always goes to a human.
    if (m.evidenceSource === "video" && video && (a.verdict === "YES" ? a.codeSeen : a.verdict === "NO") && this.confident(a)) {
      return { assessment: a, decision: { kind: "propose", outcome: a.verdict as "YES" | "NO", reason: a.reason } };
    }
    return { assessment: a, decision: { kind: "review" } };
  }

  private async apply(marketId: string, a: Assessment | null, decision: Decision) {
    await this.engine.withLock(async () => {
      const m = await this.engine.markets.findOneBy({ id: marketId });
      if (!m || m.status !== "closed" || (m.reviewStatus !== "resolving" && m.reviewStatus !== "awaiting_proof")) return;
      m.resolveCheckedAt = Date.now();
      if (a) {
        m.aiVerdict = a.verdict;
        m.aiReason = a.reason;
        m.aiConfidence = a.confidence;
        m.aiEvidence = a.evidence || null;
      }
      if (decision.kind === "review") m.reviewStatus = "under_review";
      await this.engine.markets.save(m);
      if (decision.kind === "propose") {
        const proofs = await this.proofs.find({ where: { marketId }, order: { createdAt: "DESC" }, take: 20 });
        const raw = JSON.stringify({
          marketId,
          reviewer: "backr-agent",
          model: config.ai.model,
          source: m.evidenceSource,
          outcome: decision.outcome,
          reason: decision.reason,
          verdict: a?.verdict ?? null,
          confidence: a?.confidence ?? null,
          evidence: a?.evidence ?? null,
          resolutionUrl: m.resolutionUrl,
          challengeCode: m.challengeCode,
          snapshotSha256: a?.snapshot ? sha256(a.snapshot) : null,
          proofs,
          reviewedAt: Date.now(),
        });
        await this.engine.proposeCommitmentResultInner(marketId, decision.outcome, decision.reason.slice(0, 500), raw, "agent");
        this.log.log(`agent proposed ${decision.outcome} for ${marketId}`);
      } else {
        this.events.emit({ type: "market", marketId });
      }
    });
  }
}
