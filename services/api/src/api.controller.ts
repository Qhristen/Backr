/** REST + SSE API (contract in packages/shared/src/api.ts). */
import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  Body,
  Controller,
  Get,
  Headers,
  Header,
  HttpException,
  Injectable,
  Param,
  Post,
  Query,
  Redirect,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
  Sse,
  type MessageEvent,
} from "@nestjs/common";
import { In } from "typeorm";
import { type Observable, map } from "rxjs";
import {
  type AgentDto,
  type AgentNoteRequest,
  type ConfigDto,
  type GroupLeaderboardDto,
  type LeaderRow,
  type LinkDto,
  type LeaderboardDto,
  type MarketDto,
  type PrepareAgentRequest,
  type PrepareOrderRequest,
  type PrepareResponse,
  type SubmitRequest,
  type SubmitResponse,
  type WalletDto,
  type CommitmentDraft,
  agentNoteMessage,
  commitmentCreatePayload,
  commitmentMessage,
  joinGroupMessage,
} from "@backr/shared";
import { verifyMessage } from "@backr/sdk";
import { FileInterceptor } from "@nestjs/platform-express";
import { ChainService, type PreparedTx } from "./chain.service.js";
import { CommitmentService, MAX_VIDEO_BYTES, type CommitmentInput } from "./commitment.service.js";
import { AiService } from "./ai.service.js";
import { config } from "./config.js";
import { EngineService, HttpishError, type OrderIntent } from "./engine.service.js";
import { EventsService } from "./events.service.js";
import { GroupsService } from "./groups.service.js";
import { StravaService } from "./strava.service.js";

type Intent =
  | { kind: "order"; order: OrderIntent; message?: string; tx?: PreparedTx; expiresAt: number }
  | { kind: "agent"; wallet: string; name: string; description: string; message?: string; tx?: PreparedTx; expiresAt: number };

/** Validate Telegram Mini App initData (HMAC-SHA256 with key = HMAC("WebAppData", bot token)). */
export function verifyTelegramInitData(
  initData: string,
  botToken: string,
  maxAgeSecs = 24 * 3600,
): { id: string; username: string | null; firstName: string | null } | null {
  if (!botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const dataCheck = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = createHmac("sha256", secret).update(dataCheck).digest("hex");
  if (expected !== hash) return null;
  const authDate = Number(params.get("auth_date") ?? 0);
  if (!authDate || Date.now() / 1000 - authDate > maxAgeSecs) return null;
  try {
    const user = JSON.parse(params.get("user") ?? "{}");
    return user?.id ? { id: String(user.id), username: user.username ?? null, firstName: user.first_name ?? null } : null;
  } catch {
    return null;
  }
}

function http(e: unknown): never {
  if (e instanceof HttpishError) throw new HttpException({ message: e.message }, e.status);
  if (e instanceof HttpException) throw e;
  throw new HttpException({ message: (e as Error).message ?? "error" }, 500);
}

@Injectable()
@Controller("api")
export class ApiController {
  private readonly intents = new Map<string, Intent>();

  constructor(
    private readonly engine: EngineService,
    private readonly chain: ChainService,
    private readonly events: EventsService,
    private readonly groups: GroupsService,
    private readonly commitments: CommitmentService,
    private readonly strava: StravaService,
    private readonly ai: AiService,
  ) {
    setInterval(() => {
      const now = Date.now();
      for (const [k, v] of this.intents) if (v.expiresAt < now) this.intents.delete(k);
    }, 30_000).unref();
  }

  // ------------------------------------------------------------------ reads

  @Get("config")
  getConfig(): ConfigDto {
    return {
      mode: this.chain.mode,
      cluster: config.cluster,
      rpcUrl: config.rpcUrl,
      programId: config.programId,
      usdcMint: config.usdcMint,
      roundSecs: config.roundSecs,
      feeBps: config.feeBps,
      disputeSecs: config.disputeSecs,
      maxQtyPerOrder: config.maxQtyPerOrder,
      minCreatorStake: config.minCreatorStake,
      minDeadlineSecs: config.minDeadlineSecs,
      aiEnabled: this.ai.enabled,
      botUsername: config.telegram.botUsername,
      miniAppShortName: config.telegram.miniAppShortName,
      webAppUrl: config.telegram.webAppUrl,
    };
  }

  @Get("health")
  health() {
    return { ok: true, mode: this.chain.mode };
  }

  @Get("markets")
  async listMarkets(@Query("marketNonce") marketNonce?: string, @Query("status") status?: string): Promise<MarketDto[]> {
    const where: any = {};
    if (marketNonce) where.marketNonce = Number(marketNonce);
    if (status === "tradable") where.status = In(["proposed", "open"]);
    else if (status === "active") where.status = In(["proposed", "open", "closed", "result_proposed"]);
    else if (status) where.status = status;
    const rows = await this.engine.markets.find({ where, order: { createdAt: "DESC" }, take: 100 });
    return rows.map((m) => this.engine.marketDto(m));
  }

  @Get("markets/:id")
  async getMarket(@Param("id") id: string): Promise<MarketDto> {
    const m = await this.engine.markets.findOneBy({ id });
    if (!m) throw new HttpException({ message: "Market not found" }, 404);
    const dto = this.engine.marketDto(m);
    if (dto.commitment) dto.commitment.noCapacity = Math.max(0, dto.commitment.noCap - (await this.engine.noExposure(m.id)));
    return dto;
  }

  @Get("markets/:id/rounds")
  async getRounds(@Param("id") id: string) {
    const rows = await this.engine.rounds.find({ where: { marketId: id }, order: { round: "DESC" }, take: 50 });
    return rows.filter((r) => r.orders > 0 || r.status === "cleared").map((r) => this.engine.roundDto(r));
  }

  @Get("markets/:id/evidence")
  async getEvidence(@Param("id") id: string) {
    const e = await this.engine.evidence.findOneBy({ marketId: id });
    if (!e) throw new HttpException({ message: "No evidence yet" }, 404);
    return e;
  }

  @Get("commitments/:id/proofs")
  async commitmentProofs(@Param("id") id: string) {
    try { return await this.commitments.listProofs(id); } catch (e) { http(e); }
  }

  @Get("proof-files/:id")
  @Header("X-Content-Type-Options", "nosniff")
  @Header("Cache-Control", "private, no-store")
  async proofFile(@Param("id") id: string) {
    try {
      const file = await this.commitments.proofFile(id);
      return new StreamableFile(file.bytes, { type: file.mime, disposition: "attachment" });
    } catch (e) { http(e); }
  }

  @Get("commitments/:id/comments")
  async commitmentComments(@Param("id") id: string) {
    try { return await this.commitments.listComments(id); } catch (e) { http(e); }
  }

  @Get("creators/:wallet")
  async creatorProfile(@Param("wallet") wallet: string) {
    const rows = await this.engine.markets.find({ where: { creator: wallet, templateId: 250 }, order: { createdAt: "DESC" } });
    const settled = rows.filter((m) => m.status === "finalized");
    const completed = settled.filter((m) => m.outcome === "YES").length;
    return { wallet, created: rows.length, settled: settled.length, completed, completionRate: settled.length ? completed / settled.length : null, markets: rows.map((m) => this.engine.marketDto(m)) };
  }

  @Post("commitments/draft")
  async commitmentDraft(@Body() body: { goal: string; target: number; unit: string; deadline: number; evidenceRule: string }) {
    try { return await this.commitments.draft(body); } catch (e) { http(e); }
  }

  private signedCommitment(wallet: string, action: string, payload: string, ts: number, signature: string) {
    if (!Number.isSafeInteger(ts) || Math.abs(Date.now() - ts) > 120_000) throw new HttpishError(400, "Signature timestamp expired");
    if (!verifyMessage(wallet, commitmentMessage(action, wallet, payload, ts), signature)) throw new HttpishError(401, "Invalid wallet signature");
  }

  @Post("commitments/generate")
  async generateCommitment(@Body() body: { prompt: string; timeZone?: string; previous?: CommitmentDraft | null }) {
    try { return await this.commitments.generate(body?.prompt, body?.timeZone ?? "UTC", body?.previous ?? null); } catch (e) { http(e); }
  }

  @Post("commitments/stake/prepare")
  async prepareStake(@Body() body: { wallet: string; amount: number }) {
    try { return await this.commitments.prepareStake(String(body?.wallet ?? ""), Number(body?.amount)); } catch (e) { http(e); }
  }

  @Post("commitments")
  async createCommitment(@Body() body: CommitmentInput & { ts: number; signature: string }) {
    try {
      this.signedCommitment(body.wallet, "create", commitmentCreatePayload(body), body.ts, body.signature);
      return await this.commitments.create(body, body.signature);
    } catch (e) { http(e); }
  }

  @Post("commitments/:id/proofs")
  async submitCommitmentProof(@Param("id") id: string, @Body() body: { wallet: string; value: number; note: string; evidenceUrl: string | null; ts: number; signature: string }) {
    try {
      const payload = JSON.stringify({ marketId: id, value: body.value, note: body.note, evidenceUrl: body.evidenceUrl ?? null });
      this.signedCommitment(body.wallet, "proof", payload, body.ts, body.signature);
      return await this.commitments.submitProof({ marketId: id, wallet: body.wallet, value: body.value, note: body.note, evidenceUrl: body.evidenceUrl }, body.signature);
    } catch (e) { http(e); }
  }

  @Post("commitments/:id/proofs/upload")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_VIDEO_BYTES } }))
  async uploadCommitmentProof(@Param("id") id: string, @Body() body: { wallet: string; value: string; note: string; ts: string; signature: string }, @UploadedFile() file?: { buffer: Buffer }) {
    try {
      if (!file?.buffer) throw new HttpishError(400, "Choose a PNG, JPEG, or PDF under 2 MB, or a video under 100 MB");
      const value = Number(body.value);
      const payload = JSON.stringify({ marketId: id, value, note: body.note, fileHash: createHash("sha256").update(file.buffer).digest("hex") });
      this.signedCommitment(body.wallet, "proof-upload", payload, Number(body.ts), body.signature);
      return await this.commitments.uploadProof({ marketId: id, wallet: body.wallet, value, note: body.note }, body.signature, file.buffer);
    } catch (e) { http(e); }
  }

  @Post("commitments/:id/comments")
  async submitCommitmentComment(@Param("id") id: string, @Body() body: { wallet: string; text: string; ts: number; signature: string }) {
    try {
      const text = String(body.text ?? "").trim().replace(/\s+/g, " ");
      this.signedCommitment(body.wallet, "comment", JSON.stringify({ marketId: id, text }), body.ts, body.signature);
      return await this.commitments.submitComment(id, body.wallet, text, body.signature);
    } catch (e) { http(e); }
  }

  @Post("commitments/:id/dispute")
  async disputeCommitment(@Param("id") id: string, @Body() body: { wallet: string; reason: string; ts: number; signature: string }) {
    try {
      const reason = String(body.reason ?? "").trim();
      if (reason.length < 20 || reason.length > 500) throw new HttpishError(400, "Dispute reason must be 20 to 500 characters");
      this.signedCommitment(body.wallet, "dispute", JSON.stringify({ marketId: id, reason }), body.ts, body.signature);
      return await this.engine.challengeCommitment(id, body.wallet, reason);
    } catch (e) { http(e); }
  }

  @Post("admin/commitments/:id/review")
  async reviewCommitment(@Param("id") id: string, @Headers("x-admin-token") token: string | undefined, @Body() body: { outcome: "YES" | "NO" | "VOID"; reason: string }) {
    try {
      this.admin(token);
      if (!["YES", "NO", "VOID"].includes(body?.outcome)) throw new HttpishError(400, "Outcome must be YES, NO, or VOID");
      const reason = String(body?.reason ?? "").trim();
      if (reason.length < 20 || reason.length > 500) throw new HttpishError(400, "Review reason must be 20 to 500 characters");
      const market = await this.engine.markets.findOneBy({ id });
      if (market?.evidenceSource === "strava" && body.outcome !== "VOID") await this.strava.syncMarket(id, market.creator!);
      const proofs = await this.commitments.listProofs(id);
      return await this.engine.proposeCommitmentResult(id, body.outcome, reason, JSON.stringify({ marketId: id, proofs, reason, reviewedAt: Date.now() }));
    } catch (e) { http(e); }
  }

  @Post("admin/commitments/:id/strava-evidence")
  async reviewerStravaEvidence(@Param("id") id: string, @Headers("x-admin-token") token: string | undefined) {
    try {
      this.admin(token);
      const market = await this.engine.markets.findOneBy({ id });
      if (!market || market.evidenceSource !== "strava" || !market.creator) throw new HttpishError(404, "Strava commitment not found");
      await this.strava.syncMarket(id, market.creator);
      const fresh = await this.engine.markets.findOneByOrFail({ id });
      return { syncedAt: fresh.evidenceSyncedAt, ...fresh.stravaEvidence };
    } catch (e) { http(e); }
  }

  @Get("integrations/strava/status/:wallet")
  stravaStatus(@Param("wallet") wallet: string) {
    return this.strava.status(wallet);
  }

  @Post("integrations/strava/connect")
  async connectStrava(@Body() body: { wallet: string; ts: number; signature: string }) {
    try {
      this.signedCommitment(body.wallet, "strava-connect", "{}", body.ts, body.signature);
      return await this.strava.begin(body.wallet);
    } catch (e) { http(e); }
  }

  @Get("integrations/strava/callback")
  @Redirect()
  async stravaCallback(@Query("code") code: string, @Query("state") state: string, @Query("scope") scope: string) {
    try { return await this.strava.callback(code, state, scope ?? ""); } catch (e) { http(e); }
  }

  @Post("integrations/strava/disconnect")
  async disconnectStrava(@Body() body: { wallet: string; ts: number; signature: string }) {
    try {
      this.signedCommitment(body.wallet, "strava-disconnect", "{}", body.ts, body.signature);
      return await this.strava.disconnect(body.wallet);
    } catch (e) { http(e); }
  }

  @Post("commitments/:id/strava-sync")
  async syncStrava(@Param("id") id: string, @Body() body: { wallet: string; ts: number; signature: string }) {
    try {
      this.signedCommitment(body.wallet, "strava-sync", JSON.stringify({ marketId: id }), body.ts, body.signature);
      return await this.strava.syncMarket(id, body.wallet);
    } catch (e) { http(e); }
  }

  @Get("integrations/strava/webhook")
  stravaWebhookVerify(@Query("hub.mode") mode: string, @Query("hub.challenge") challenge: string, @Query("hub.verify_token") token: string) {
    try { return this.strava.verifyWebhook(mode, challenge, token); } catch (e) { http(e); }
  }

  @Post("integrations/strava/webhook")
  stravaWebhook(@Body() body: { object_type?: string; aspect_type?: string; owner_id?: number; subscription_id?: number }) {
    return this.strava.webhook(body ?? {});
  }

  @Get("orders")
  async listOrders(@Query("wallet") wallet?: string, @Query("marketId") marketId?: string, @Query("limit") limit?: string) {
    const where: any = {};
    if (wallet) where.wallet = wallet;
    if (marketId) where.marketId = marketId;
    const rows = await this.engine.orders.find({ where, order: { createdAt: "DESC" }, take: Math.min(Number(limit) || 50, 200) });
    const markets = await this.engine.markets.findBy({ id: In([...new Set(rows.map((o) => o.marketId))]) });
    const wallets = await this.engine.wallets.findBy({ wallet: In([...new Set(rows.map((o) => o.wallet))]) });
    return rows.map((o) =>
      this.engine.orderDto(o, markets.find((m) => m.id === o.marketId) ?? null, wallets.find((w) => w.wallet === o.wallet) ?? null),
    );
  }

  @Get("wallets/:wallet")
  async getWallet(@Param("wallet") wallet: string): Promise<WalletDto> {
    const w = await this.engine.wallet(wallet);
    const usdc = this.chain.enabled ? await this.chain.usdcBalance(wallet) : w.balance;
    return { wallet, usdc, mode: this.chain.mode, isAgent: w.isAgent, name: w.name };
  }

  @Get("wallets/:wallet/positions")
  async getPositions(@Param("wallet") wallet: string) {
    const rows = await this.engine.positions.find({ where: { wallet } });
    const markets = await this.engine.markets.findBy({ id: In(rows.map((p) => p.marketId)) });
    return rows
      .map((p) => this.engine.positionDto(p, markets.find((m) => m.id === p.marketId)))
      .sort((a, b) => Number(b.yesQty + b.noQty > 0) - Number(a.yesQty + a.noQty > 0));
  }

  @Get("leaderboard")
  async leaderboard(@Query("marketNonce") marketNonce?: string): Promise<LeaderboardDto> {
    const positions = await this.engine.positions.find({ where: marketNonce ? { marketNonce: Number(marketNonce) } : {} });
    const markets = await this.engine.markets.findBy({ id: In([...new Set(positions.map((p) => p.marketId))]) });
    const wallets = await this.engine.wallets.find();
    const orders = await this.engine.orders.find({ where: marketNonce ? { marketNonce: Number(marketNonce) } : {}, select: { wallet: true } });
    const rows = new Map<string, LeaderRow>();
    for (const p of positions) {
      const dto = this.engine.positionDto(p, markets.find((m) => m.id === p.marketId));
      const w = wallets.find((x) => x.wallet === p.wallet);
      const row = rows.get(p.wallet) ?? { wallet: p.wallet, name: w ? this.engine.displayName(w) : p.wallet.slice(0, 8), isAgent: !!(w?.isAgent || p.isAgent), pnl: 0, volume: 0, orders: 0 };
      row.pnl += dto.pnl;
      row.volume += p.volume;
      rows.set(p.wallet, row);
    }
    for (const o of orders) {
      const r = rows.get(o.wallet);
      if (r) r.orders++;
    }
    const all = [...rows.values()].sort((a, b) => b.pnl - a.pnl);
    const humans = all.filter((r) => !r.isAgent);
    const agents = all.filter((r) => r.isAgent);
    const sum = (xs: LeaderRow[]) => ({ pnl: xs.reduce((s, r) => s + r.pnl, 0), volume: xs.reduce((s, r) => s + r.volume, 0) });
    return { humans: humans.slice(0, 50), agents, totals: { humans: sum(humans), agents: sum(agents) } };
  }

  @Get("activity")
  async getActivity(@Query("marketNonce") marketNonce?: string, @Query("marketId") marketId?: string, @Query("limit") limit?: string) {
    const where: any = {};
    if (marketNonce) where.marketNonce = Number(marketNonce);
    if (marketId) where.marketId = marketId;
    return this.engine.activity.find({ where, order: { id: "DESC" }, take: Math.min(Number(limit) || 50, 200) });
  }

  @Get("agents")
  async listAgents(): Promise<AgentDto[]> {
    const agents = await this.engine.agents.find({ order: { registeredAt: "ASC" } });
    const board = await this.leaderboard();
    return agents.map((a) => {
      const r = board.agents.find((x) => x.wallet === a.wallet);
      return { ...a, pnl: r?.pnl ?? 0, volume: r?.volume ?? 0, orders: r?.orders ?? 0 };
    });
  }

  @Sse("stream")
  stream(): Observable<MessageEvent> {
    return this.events.stream.pipe(map((e) => ({ data: e }) as MessageEvent));
  }

  // ------------------------------------------------------------------ writes

  @Post("faucet")
  async faucet(@Body() body: { wallet: string }): Promise<WalletDto> {
    try {
      const wallet = String(body?.wallet ?? "");
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) throw new HttpishError(400, "invalid wallet");
      if (this.chain.enabled) {
        if ((await this.chain.usdcBalance(wallet)) >= 1_000 * 1e6) throw new HttpishError(429, "Faucet limit: you already have 1000+ test USDC");
        await this.chain.faucet(wallet, config.faucetAmount);
      } else {
        const w = await this.engine.wallet(wallet);
        if (w.balance >= 1_000 * 1e6) throw new HttpishError(429, "Faucet limit: you already have 1000+ test USDC");
        await this.engine.wallets.increment({ wallet }, "balance", config.faucetAmount);
      }
      return this.getWallet(wallet);
    } catch (e) {
      http(e);
    }
  }

  @Post("orders/prepare")
  async prepareOrder(@Body() body: PrepareOrderRequest): Promise<PrepareResponse> {
    try {
      const { intent, market } = await this.engine.validateOrder(body);
      const intentId = randomUUID();
      const expiresAt = Date.now() + 90_000;
      if (this.chain.enabled) {
        const tx = await this.chain.prepareOrderTx({
          spec: this.engine.spec(market),
          createCloseTs: intent.createsMarket ? market.chainCloseTs : null,
          round: intent.round,
          nonce: intent.nonce,
          side: intent.side,
          limitTick: intent.limitTick,
          qty: intent.qty,
          wallet: intent.wallet,
        });
        this.intents.set(intentId, { kind: "order", order: intent, tx, expiresAt });
        return { intentId, mode: "solana", tx: tx.txBase64, expiresAt };
      }
      const message = [
        "Backr order (devnet simulation)",
        `intent: ${intentId}`,
        `market: ${market.question} [${market.id}]`,
        `side: ${body.side} · limit: ${intent.limitTick}¢ · qty: ${intent.qty / 1e6} shares · escrow: ${(intent.escrow / 1e6).toFixed(6)} USDC`,
        `round: ${intent.round} · nonce: ${intent.nonce}`,
      ].join("\n");
      this.intents.set(intentId, { kind: "order", order: intent, message, expiresAt });
      return { intentId, mode: "sim", message, expiresAt };
    } catch (e) {
      http(e);
    }
  }

  @Post("agents/prepare")
  async prepareAgent(@Body() body: PrepareAgentRequest): Promise<PrepareResponse> {
    try {
      const name = String(body?.name ?? "").trim();
      const description = String(body?.description ?? "").trim();
      if (!name || name.length > 32) throw new HttpishError(400, "name must be 1..32 characters");
      if (description.length > 200) throw new HttpishError(400, "description must be ≤ 200 characters");
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(body.wallet)) throw new HttpishError(400, "invalid wallet");
      if (await this.engine.agents.existsBy({ wallet: body.wallet })) throw new HttpishError(409, "Agent already registered");
      const intentId = randomUUID();
      const expiresAt = Date.now() + 90_000;
      if (this.chain.enabled) {
        const tx = await this.chain.prepareRegisterAgentTx(body.wallet, name, description);
        this.intents.set(intentId, { kind: "agent", wallet: body.wallet, name, description, tx, expiresAt });
        return { intentId, mode: "solana", tx: tx.txBase64, expiresAt };
      }
      const message = `Backr agent registration (devnet simulation)\nintent: ${intentId}\nwallet: ${body.wallet}\nname: ${name}\n${description}`;
      this.intents.set(intentId, { kind: "agent", wallet: body.wallet, name, description, message, expiresAt });
      return { intentId, mode: "sim", message, expiresAt };
    } catch (e) {
      http(e);
    }
  }

  @Post("submit")
  async submit(@Body() body: SubmitRequest): Promise<SubmitResponse> {
    try {
      const intent = this.intents.get(body?.intentId);
      if (!intent || intent.expiresAt < Date.now()) throw new HttpishError(410, "Intent expired — please try again");
      this.intents.delete(body.intentId);
      const wallet = intent.kind === "order" ? intent.order.wallet : intent.wallet;
      let sendTx: (() => Promise<string>) | null = null;
      if (this.chain.enabled) {
        if (!body.signedTx || !intent.tx) throw new HttpishError(400, "signedTx required");
        const tx = intent.tx;
        sendTx = () => this.chain.submitSignedTx(body.signedTx!, tx.messageBase64);
      } else {
        if (!body.signature || !intent.message || !verifyMessage(wallet, intent.message, body.signature)) {
          throw new HttpishError(401, "Invalid signature");
        }
      }
      if (intent.kind === "order") {
        const order = await this.engine.acceptOrder(intent.order, sendTx);
        return { ok: true, signature: order.signature, order };
      }
      const signature = sendTx ? await sendTx() : null;
      await this.engine.agents.save(
        this.engine.agents.create({ wallet, name: intent.name, description: intent.description, onchain: this.chain.enabled, registeredAt: Date.now() }),
      );
      const w = await this.engine.wallet(wallet);
      await this.engine.wallets.update({ wallet }, { isAgent: true, name: intent.name });
      await this.engine.positions.update({ wallet }, { isAgent: true });
      await this.engine.addActivity("agent_note", `🤖 New AI agent registered: ${intent.name} — ${intent.description}`, { wallet, isAgent: true });
      return {
        ok: true,
        signature,
        agent: { wallet, name: intent.name, description: intent.description, onchain: this.chain.enabled, registeredAt: w.createdAt, pnl: 0, volume: 0, orders: 0 },
      };
    } catch (e) {
      http(e);
    }
  }

  @Post("agents/notes")
  async agentNote(@Body() body: AgentNoteRequest) {
    try {
      const agent = await this.engine.agents.findOneBy({ wallet: body?.wallet });
      if (!agent) throw new HttpishError(403, "Only registered agents can post notes");
      if (Math.abs(Date.now() - Number(body.ts)) > 120_000) throw new HttpishError(400, "stale note");
      const text = String(body.text ?? "").slice(0, 200);
      if (!verifyMessage(body.wallet, agentNoteMessage({ ...body, text }), body.signature)) throw new HttpishError(401, "Invalid signature");
      const m = body.marketId ? await this.engine.markets.findOneBy({ id: body.marketId }) : null;
      await this.engine.addActivity("agent_note", `🤖 ${agent.name}: ${text}`, { marketNonce: m?.marketNonce ?? null, marketId: m?.id ?? null, wallet: agent.wallet, isAgent: true });
      this.events.publish({ type: "agent_note", marketId: m?.id ?? null, marketNonce: m?.marketNonce ?? null, wallet: agent.wallet, name: agent.name, text });
      return { ok: true };
    } catch (e) {
      http(e);
    }
  }

  @Post("telegram/link")
  async linkTelegram(@Body() body: { wallet: string; initData: string; signature: string }) {
    try {
      const user = verifyTelegramInitData(String(body?.initData ?? ""), config.telegram.token);
      if (!user) throw new HttpishError(401, "Invalid Telegram initData");
      const message = `backr-link-telegram\n${body.wallet}\n${body.initData}`;
      if (!verifyMessage(body.wallet, message, body.signature)) throw new HttpishError(401, "Invalid signature");
      await this.engine.wallet(body.wallet);
      await this.engine.wallets.update({ telegramId: user.id }, { telegramId: null });
      await this.engine.wallets.update(
        { wallet: body.wallet },
        {
          telegramId: user.id,
          telegramUsername: user.username,
          // group recaps read best with first names ("Tobi called it")
          ...(user.firstName ? { name: user.firstName.slice(0, 32) } : user.username ? { name: `@${user.username}` } : {}),
        },
      );
      return { ok: true };
    } catch (e) {
      http(e);
    }
  }

  // ------------------------------------------------------------------ groups

  @Get("links/:code")
  async link(@Param("code") code: string): Promise<LinkDto> {
    const r = await this.groups.resolveLink(code);
    if (!r) throw new HttpException({ message: "Link not found" }, 404);
    return { code, marketId: r.link.marketId, group: r.link.chatId ? { title: r.chat?.title ?? null } : null };
  }

  @Post("groups/join")
  async joinGroup(@Body() body: { wallet: string; code: string; signature: string }) {
    try {
      const wallet = String(body?.wallet ?? "");
      const code = String(body?.code ?? "");
      if (!verifyMessage(wallet, joinGroupMessage(wallet, code), String(body?.signature ?? ""))) throw new HttpishError(401, "Invalid signature");
      const r = await this.groups.resolveLink(code);
      if (!r?.link.chatId) throw new HttpishError(404, "Group link not found");
      const w = await this.engine.wallet(wallet);
      await this.groups.join(r.link.chatId, wallet, w.telegramId);
      return { ok: true, title: r.chat?.title ?? null };
    } catch (e) {
      http(e);
    }
  }

  @Get("groups/:code/leaderboard")
  async groupLeaderboard(@Param("code") code: string): Promise<GroupLeaderboardDto> {
    const r = await this.groups.resolveLink(code);
    if (!r?.link.chatId) throw new HttpException({ message: "Group link not found" }, 404);
    return this.groups.leaderboard(r.link.chatId);
  }

  // ------------------------------------------------------------------ admin

  private admin(token?: string) {
    if (!config.adminToken || token !== config.adminToken) throw new HttpException({ message: "admin token required" }, 401);
  }

}
