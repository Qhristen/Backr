/** Batch auction keeper for commitment markets. */
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, type Repository } from "typeorm";
import {
  type ClearResult,
  type MarketDto,
  type MarketSpec,
  type OrderDto,
  type PositionDto,
  type PositionState,
  type RoundDto,
  type Side,
  SIDE_NO,
  SIDE_YES,
  TEMPLATE_CODES,
  type TemplateId,
  TemplateId as Template,
  clearRound,
  creditFill,
  emptyBook,
  escrowFor,
  formatShares,
  isValidTick,
  orderFill,
  parseMarketKey,
  redeemAmounts,
  trustLevel,
  type CommitmentEvidenceSource,
  voidRefundAmount,
} from "@backr/shared";
import { AiService } from "./ai.service.js";
import { ChainService, REASON } from "./chain.service.js";
import { config } from "./config.js";
import {
  ActivityEntity,
  AgentEntity,
  CallEntity,
  CommitmentProofEntity,
  EvidenceEntity,
  MarketEntity,
  OrderEntity,
  PositionEntity,
  RoundEntity,
  WalletEntity,
} from "./entities.js";
import { EventsService } from "./events.service.js";

export class HttpishError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const EMPTY_RESULT: ClearResult = { price: 0, volume: 0, excessSide: 0, marginalTick: 0, ratioNum: 1, ratioDen: 1 };
const TRADABLE: MarketDto["status"][] = ["proposed", "open"];

export interface OrderIntent {
  marketId: string;
  wallet: string;
  side: Side;
  limitTick: number;
  qty: number;
  round: number;
  nonce: number;
  escrow: number;
  createsMarket: boolean;
}

@Injectable()
export class EngineService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("Engine");
  private timer: NodeJS.Timeout | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private ticking = false;
  private readonly nudged = new Set<string>();

  constructor(
    @InjectRepository(MarketEntity) readonly markets: Repository<MarketEntity>,
    @InjectRepository(RoundEntity) readonly rounds: Repository<RoundEntity>,
    @InjectRepository(OrderEntity) readonly orders: Repository<OrderEntity>,
    @InjectRepository(PositionEntity) readonly positions: Repository<PositionEntity>,
    @InjectRepository(WalletEntity) readonly wallets: Repository<WalletEntity>,
    @InjectRepository(AgentEntity) readonly agents: Repository<AgentEntity>,
    @InjectRepository(ActivityEntity) readonly activity: Repository<ActivityEntity>,
    @InjectRepository(EvidenceEntity) readonly evidence: Repository<EvidenceEntity>,
    @InjectRepository(CallEntity) readonly calls: Repository<CallEntity>,
    @InjectRepository(CommitmentProofEntity) readonly commitmentProofs: Repository<CommitmentProofEntity>,
    private readonly chain: ChainService,
    private readonly events: EventsService,
    private readonly ai: AiService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), 1000);
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Serialize all state mutations (single-process keeper; SQLite has one writer anyway). */
  withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private get roundMs() {
    return config.roundSecs * 1000;
  }
  private get disputeMs() {
    return config.disputeSecs * 1000;
  }

  spec(m: MarketEntity): MarketSpec {
    return parseMarketKey(m.id);
  }

  async wallet(addr: string): Promise<WalletEntity> {
    let w = await this.wallets.findOneBy({ wallet: addr });
    if (!w) {
      w = this.wallets.create({ wallet: addr, name: null, isAgent: false, telegramId: null, telegramUsername: null, balance: 0, createdAt: Date.now() });
      await this.wallets.save(w);
    }
    return w;
  }

  displayName(w: Pick<WalletEntity, "wallet" | "name">): string {
    return w.name ?? `${w.wallet.slice(0, 4)}…${w.wallet.slice(-4)}`;
  }

  async addActivity(kind: string, text: string, o: { marketNonce?: number | null; marketId?: string | null; wallet?: string | null; isAgent?: boolean } = {}) {
    const row = await this.activity.save(
      this.activity.create({ kind, text, marketNonce: o.marketNonce ?? null, marketId: o.marketId ?? null, wallet: o.wallet ?? null, isAgent: !!o.isAgent, createdAt: Date.now() }),
    );
    this.events.emit({ type: "activity", marketNonce: o.marketNonce ?? undefined, marketId: o.marketId ?? undefined });
    return row;
  }

  // =================================================================== orders

  private async checkCommitmentExposure(m: MarketEntity, wallet: string, qty: number, side: Side) {
    if (m.templateId !== Template.COMMITMENT) return;
    const experienced = await this.calls.existsBy({ wallet });
    const cap = (experienced ? 200 : 50) * 1_000_000;
    const pos = await this.positions.findOneBy({ marketId: m.id, wallet });
    const open = await this.orders.findBy({ marketId: m.id, wallet, status: "open" });
    const exposure = (pos?.yesQty ?? 0) + (pos?.noQty ?? 0) + open.reduce((sum, o) => sum + o.qty, 0);
    if (exposure + qty > cap) throw new HttpishError(400, `Per-market cap is ${cap / 1e6} shares for this wallet`);
    if (side === SIDE_NO) {
      const left = this.noCap(m) - (await this.noExposure(m.id));
      if (qty > left) {
        throw new HttpishError(400, `NO is capped at the creator's stake. ${formatShares(Math.max(0, left))} NO shares are left in this market`);
      }
    }
  }

  /**
   * Total NO shares allowed in a commitment market (micro-shares). Each share pays at most 1 USDC, so
   * capping NO at the creator's stake means a creator can never earn more by failing on purpose
   * (through any number of wallets) than the stake they forfeit.
   */
  noCap(m: Pick<MarketEntity, "creatorStake" | "evidenceSource">): number {
    const stake = m.creatorStake ?? 0;
    // Creator-evidence markets (video, manual) can be failed on purpose without anyone noticing: smaller NO cap.
    return Math.floor(trustLevel(m.evidenceSource as CommitmentEvidenceSource) === "creator" ? stake * config.manualNoCapRatio : stake);
  }

  /** NO shares held (after auto-merge) plus NO shares in open orders. */
  async noExposure(marketId: string): Promise<number> {
    const held = await this.positions.sum("noQty", { marketId });
    const pending = await this.orders.sum("qty", { marketId, status: "open", side: SIDE_NO });
    return (held ?? 0) + (pending ?? 0);
  }

  /** Validate an order and compute its round/nonce/escrow (no state change). */
  async validateOrder(req: { marketId: string; wallet: string; side: "YES" | "NO"; limitTick: number; qty: number }): Promise<{ intent: OrderIntent; market: MarketEntity }> {
    const m = await this.markets.findOneBy({ id: req.marketId });
    if (!m) throw new HttpishError(404, "Market not found");
    if (!TRADABLE.includes(m.status)) throw new HttpishError(409, `Market is ${m.status}`);
    const now = Date.now();
    if (now >= m.chainCloseTs * 1000) throw new HttpishError(409, "Market is closing");
    if (m.templateId === Template.COMMITMENT && now >= m.closeAt) throw new HttpishError(409, "Commitment deadline has passed");
    if (req.side !== "YES" && req.side !== "NO") throw new HttpishError(400, "side must be YES or NO");
    if (m.templateId === Template.COMMITMENT && m.creator === req.wallet && req.side === "NO") {
      throw new HttpishError(403, "Creators cannot trade against their own commitments");
    }
    if (!isValidTick(req.limitTick)) throw new HttpishError(400, "limitTick must be an integer 1..99");
    if (!Number.isInteger(req.qty) || req.qty <= 0 || req.qty > config.maxQtyPerOrder) {
      throw new HttpishError(400, `qty must be 1..${config.maxQtyPerOrder} micro-shares`);
    }
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(req.wallet)) throw new HttpishError(400, "invalid wallet address");
    await this.checkCommitmentExposure(m, req.wallet, req.qty, req.side === "YES" ? SIDE_YES : SIDE_NO);
    if (m.status === "open" && m.roundOrders > 0 && m.roundEndsAt != null && now >= m.roundEndsAt) {
      throw new HttpishError(409, "Round is clearing — try again in a moment");
    }
    const round = m.currentRound;
    const nonce = await this.orders.countBy({ marketId: m.id, round, wallet: req.wallet });
    if (nonce >= config.maxOrdersPerWalletPerRound) throw new HttpishError(429, "Per-round order limit reached for this wallet");
    const escrow = escrowFor(req.qty, req.limitTick);
    const balance = this.chain.enabled ? await this.chain.usdcBalance(req.wallet) : (await this.wallet(req.wallet)).balance;
    if (balance < escrow) throw new HttpishError(402, `Insufficient test USDC: need ${(escrow / 1e6).toFixed(2)}, have ${(balance / 1e6).toFixed(2)} — use the faucet`);
    return {
      market: m,
      intent: {
        marketId: m.id,
        wallet: req.wallet,
        side: req.side === "YES" ? SIDE_YES : SIDE_NO,
        limitTick: req.limitTick,
        qty: req.qty,
        round,
        nonce,
        escrow,
        createsMarket: !m.onchain,
      },
    };
  }

  /**
   * Apply an order that was signed by the wallet. In solana mode `sendTx` sends the co-signed
   * transaction first (inside the lock, so no round can clear in between).
   */
  async acceptOrder(intent: OrderIntent, sendTx: (() => Promise<string>) | null): Promise<OrderDto> {
    return this.withLock(async () => {
      const m = await this.markets.findOneBy({ id: intent.marketId });
      if (!m || !TRADABLE.includes(m.status)) throw new HttpishError(409, "Market is no longer open");
      if (m.templateId === Template.COMMITMENT && m.creator === intent.wallet && intent.side === SIDE_NO) {
        throw new HttpishError(403, "Creators cannot trade against their own commitments");
      }
      await this.checkCommitmentExposure(m, intent.wallet, intent.qty, intent.side);
      const now = Date.now();
      if (m.templateId === Template.COMMITMENT && now >= m.closeAt) throw new HttpishError(409, "Commitment deadline has passed");
      if (m.currentRound !== intent.round || (m.roundOrders > 0 && m.roundEndsAt != null && now >= m.roundEndsAt)) {
        throw new HttpishError(409, "The round moved on — please place the order again");
      }
      if ((await this.orders.countBy({ marketId: m.id, round: intent.round, wallet: intent.wallet })) !== intent.nonce) {
        throw new HttpishError(409, "Order already submitted — please place it again");
      }
      const w = await this.wallet(intent.wallet);
      if (!this.chain.enabled && w.balance < intent.escrow) throw new HttpishError(402, "Insufficient test USDC");
      const signature = sendTx ? await sendTx() : null;
      if (!this.chain.enabled) await this.wallets.decrement({ wallet: w.wallet }, "balance", intent.escrow);

      if (!m.onchain) {
        m.onchain = true;
        m.status = "open";
        m.vault += config.dustBuffer;
        m.roundStartAt = now;
        m.roundEndsAt = Math.min(now + this.roundMs, m.chainCloseTs * 1000);
      } else if (m.roundOrders === 0 && (m.roundEndsAt == null || now >= m.roundEndsAt)) {
        m.roundStartAt = now;
        m.roundEndsAt = Math.min(now + this.roundMs, m.chainCloseTs * 1000);
      }
      const book = intent.side === SIDE_YES ? m.yesBook : m.noBook;
      book[intent.limitTick - 1] = (book[intent.limitTick - 1] ?? 0) + intent.qty;
      m.roundOrders += 1;
      m.vault += intent.escrow;
      await this.markets.save(m);

      const isAgent = (await this.agents.existsBy({ wallet: w.wallet })) || w.isAgent;
      const order = await this.orders.save(
        this.orders.create({
          id: `${m.id}:${intent.round}:${intent.wallet}:${intent.nonce}`,
          marketId: m.id,
          marketNonce: m.marketNonce,
          round: intent.round,
          wallet: intent.wallet,
          nonce: intent.nonce,
          side: intent.side,
          limitTick: intent.limitTick,
          qty: intent.qty,
          escrow: intent.escrow,
          status: "open",
          claimed: false,
          isAgent,
          signature,
          createdAt: now,
        }),
      );
      const sideName = intent.side === SIDE_YES ? "YES" : "NO";
      await this.addActivity(
        "order",
        `${isAgent ? "🤖 " : ""}${this.displayName(w)} bid ${sideName} at ${intent.limitTick}¢ ×${formatShares(intent.qty)} — ${m.question}`,
        { marketNonce: m.marketNonce, marketId: m.id, wallet: w.wallet, isAgent },
      );
      this.events.publish({ type: "order", marketId: m.id, marketNonce: m.marketNonce, wallet: w.wallet, isAgent });
      this.events.emit({ type: "order", marketNonce: m.marketNonce, marketId: m.id });
      this.events.emit({ type: "market", marketNonce: m.marketNonce, marketId: m.id });
      await this.maybeNudge(m);
      return this.orderDto(order, m, w);
    });
  }

  /** "8 orders for YES at 35¢ — who's taking NO at 65¢?" once per market round. */
  private async maybeNudge(m: MarketEntity) {
    const key = `${m.id}:${m.currentRound}`;
    if (this.nudged.has(key) || m.roundOrders < 3) return;
    const yes = m.yesBook.reduce((a, b) => a + b, 0);
    const no = m.noBook.reduce((a, b) => a + b, 0);
    if (yes > 0 && no > 0) return;
    const roundOrders = await this.orders.findBy({ marketId: m.id, round: m.currentRound });
    const side = yes > 0 ? SIDE_YES : SIDE_NO;
    const best = Math.max(...roundOrders.filter((o) => o.side === side).map((o) => o.limitTick));
    const text = `${roundOrders.length} orders for ${side === SIDE_YES ? "YES" : "NO"} at up to ${best}¢ — who's taking ${side === SIDE_YES ? "NO" : "YES"} at ${100 - best}¢?`;
    this.nudged.add(key);
    this.events.publish({ type: "nudge", marketId: m.id, marketNonce: m.marketNonce, text });
  }

  // =================================================================== crank

  private async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.withLock(async () => {
        const now = Date.now();
        const open = await this.markets.find({ where: { status: In(TRADABLE) } });
        for (const m of open) {
          try {
            if (now >= m.chainCloseTs * 1000) {
              await this.closeMarketInner(m, "Market reached its deadline", REASON.DEADLINE);
              if (m.templateId === Template.COMMITMENT && m.status === "expired") {
                await this.settleCreatorStake(m, "VOID", []);
                await this.markets.save(m);
              }
              if (m.templateId === Template.COMMITMENT && m.status === "closed" && m.reviewStatus === "tracking") {
                // The resolver agent (resolver.service.ts) does the slow AI checks outside this lock.
                const proof = await this.commitmentProofs.findOne({ where: { marketId: m.id }, order: { createdAt: "DESC" } });
                if (m.evidenceSource === "webpage") m.reviewStatus = "resolving";
                else m.reviewStatus = proof ? (m.evidenceSource === "strava" ? "under_review" : "resolving") : "awaiting_proof";
                await this.markets.save(m);
              }
            } else if (m.status === "open" && m.roundOrders > 0 && m.roundEndsAt != null && now >= m.roundEndsAt) {
              await this.settleRoundInner(m, "cleared", null, REASON.NONE);
            }
          } catch (e) {
            this.log.error(`crank ${m.id}: ${(e as Error).message}`);
          }
        }
        const proposed = await this.markets.find({ where: { status: "result_proposed" } });
        for (const m of proposed) {
          if (m.finalizeAt != null && now >= m.finalizeAt) {
            await this.finalizeInner(m).catch((e) => this.log.error(`finalize ${m.id}: ${(e as Error).message}`));
          }
        }
      });
    } finally {
      this.ticking = false;
    }
  }

  /** Clear (uniform price) or void the running round, then crank claims for all its orders. */
  private async settleRoundInner(m: MarketEntity, kind: "cleared" | "voided", reasonText: string | null, code: number) {
    const round = m.currentRound;
    if (kind === "cleared") await this.chain.clearRound(m.id, round);
    else await this.chain.voidRound(m.id, round, code);
    const result = kind === "cleared" ? clearRound(m.yesBook, m.noBook, m.lastPrice ?? 0) : EMPTY_RESULT;
    await this.recordRound(m, round, kind, result, reasonText);
    const now = Date.now();
    if (result.volume > 0) {
      m.lastPrice = result.price;
      m.matchedVolume += result.volume;
    }
    this.advance(m, now);
    if (now >= m.chainCloseTs * 1000) {
      m.status = "closed";
      m.closedAt = now;
    }
    await this.markets.save(m);
    await this.claimRound(m, round, { ...result, voided: kind === "voided" });

    const text =
      kind === "voided"
        ? reasonText ?? `Round ${round + 1} voided — all orders refunded`
        : result.volume > 0
          ? `Round ${round + 1} cleared at ${result.price}¢ — ${formatShares(result.volume)} shares matched · ${m.question}`
          : `Round ${round + 1}: no match — orders refunded · ${m.question}`;
    await this.addActivity(kind === "voided" ? "round_voided" : "round_cleared", text, { marketNonce: m.marketNonce, marketId: m.id });
    this.events.publish({ type: "round_settled", marketId: m.id, marketNonce: m.marketNonce, round, status: kind, price: result.price, volume: result.volume, reason: reasonText });
    this.events.emit({ type: "round", marketNonce: m.marketNonce, marketId: m.id });
    this.events.emit({ type: "market", marketNonce: m.marketNonce, marketId: m.id });
  }

  private async recordRound(m: MarketEntity, round: number, kind: "cleared" | "voided", r: ClearResult, reason: string | null) {
    await this.rounds.save(
      this.rounds.create({
        id: `${m.id}:${round}`,
        marketId: m.id,
        round,
        status: kind,
        price: r.price,
        volume: r.volume,
        excessSide: r.excessSide,
        marginalTick: r.marginalTick,
        ratioNum: r.ratioNum,
        ratioDen: r.ratioDen,
        reason,
        orders: m.roundOrders,
        clearedAt: Date.now(),
      }),
    );
  }

  private advance(m: MarketEntity, now: number) {
    m.yesBook = emptyBook();
    m.noBook = emptyBook();
    m.roundOrders = 0;
    m.currentRound += 1;
    m.roundStartAt = now;
    m.roundEndsAt = Math.min(now + this.roundMs, m.chainCloseTs * 1000);
  }

  private async position(m: MarketEntity, wallet: string, isAgent: boolean): Promise<PositionEntity> {
    const id = `${m.id}:${wallet}`;
    return (
      (await this.positions.findOneBy({ id })) ??
      this.positions.create({ id, marketId: m.id, marketNonce: m.marketNonce, wallet, yesQty: 0, noQty: 0, yesCost: 0, noCost: 0, spent: 0, received: 0, volume: 0, isAgent })
    );
  }

  /** claim_fill for every order of a settled round (fills, refunds incl. price improvement, auto-merge). */
  private async claimRound(m: MarketEntity, round: number, result: ClearResult & { voided: boolean }) {
    const orders = await this.orders.findBy({ marketId: m.id, round, claimed: false });
    if (!orders.length) return;
    await this.chain.claimFills(m.id, orders.map((o) => ({ round: o.round, wallet: o.wallet, nonce: o.nonce })));
    for (const o of orders) {
      const f = orderFill(result, o.side as Side, o.limitTick, o.qty, o.escrow);
      o.fill = f.fill;
      o.cost = f.cost;
      o.refund = f.refund;
      o.status = result.voided ? "voided" : f.fill === 0 ? "unfilled" : f.fill === o.qty ? "filled" : "partial";
      o.claimed = true;
      const pos = await this.position(m, o.wallet, o.isAgent);
      const st: PositionState = { yesQty: pos.yesQty, noQty: pos.noQty, yesCost: pos.yesCost, noCost: pos.noCost };
      const before = st.yesCost + st.noCost;
      const { pairs } = creditFill(st, o.side as Side, f.fill, f.cost);
      Object.assign(pos, st);
      pos.spent += f.cost;
      pos.received += pairs;
      pos.volume += f.fill;
      m.totalCostBasis += st.yesCost + st.noCost - before;
      const payout = f.refund + pairs;
      m.vault -= payout;
      if (!this.chain.enabled && payout > 0) await this.wallets.increment({ wallet: o.wallet }, "balance", payout);
      await this.positions.save(pos);
      await this.orders.save(o);
    }
    await this.markets.save(m);
  }

  /** Decisive event / window end / deadline: void the running round and stop trading. */
  async closeMarketInner(m: MarketEntity, reasonText: string, code: number) {
    const now = Date.now();
    if (m.status === "proposed") {
      m.status = "expired";
      m.closedAt = now;
      m.resolutionReason = reasonText;
      await this.markets.save(m);
      this.events.emit({ type: "market", marketNonce: m.marketNonce, marketId: m.id });
      return;
    }
    if (m.status !== "open") return;
    const round = m.currentRound;
    await this.chain.closeEarly(m.id, round, code);
    const hadOrders = m.roundOrders > 0;
    await this.recordRound(m, round, "voided", EMPTY_RESULT, `Market closed: ${reasonText}`);
    this.advance(m, now);
    m.status = "closed";
    m.closedAt = now;
    m.chainCloseTs = Math.min(m.chainCloseTs, Math.floor(now / 1000));
    m.resolutionReason = reasonText;
    await this.markets.save(m);
    if (hadOrders) await this.claimRound(m, round, { ...EMPTY_RESULT, voided: true });
    await this.addActivity("market_closed", `Trading closed — ${reasonText} · ${m.question}`, { marketNonce: m.marketNonce, marketId: m.id });
    this.events.publish({ type: "market_closed", marketId: m.id, marketNonce: m.marketNonce, reason: reasonText });
    this.events.emit({ type: "market", marketNonce: m.marketNonce, marketId: m.id });
  }

  // =================================================================== resolution

  async proposeCommitmentResult(marketId: string, outcome: "YES" | "NO" | "VOID", reason: string, evidenceRaw: string) {
    return this.withLock(() => this.proposeCommitmentResultInner(marketId, outcome, reason, evidenceRaw));
  }

  /** Same as proposeCommitmentResult, for callers that already hold the engine lock. */
  async proposeCommitmentResultInner(marketId: string, outcome: "YES" | "NO" | "VOID", reason: string, evidenceRaw: string, by: "reviewer" | "agent" = "reviewer") {
    {
      const m = await this.markets.findOneBy({ id: marketId });
      if (!m || m.templateId !== Template.COMMITMENT) throw new HttpishError(404, "Commitment not found");
      if (m.status === "open" || m.status === "proposed") throw new HttpishError(409, "Trading must close first");
      if (m.status === "finalized" || m.status === "voided" || m.status === "expired") throw new HttpishError(409, "Market already settled");
      if (outcome === "VOID") {
        if (m.status === "result_proposed") throw new HttpishError(409, "A proposed on-chain result cannot be voided; resolve the dispute before finalization");
        await this.voidMarketInner(m, reason);
        m.reviewStatus = "resolved";
        await this.settleCreatorStake(m, "VOID", []);
        await this.settleDisputeBond(m, true);
        await this.markets.save(m);
        return this.marketDto(m);
      }
      const hash = ChainService.sha256Hex(evidenceRaw);
      if (m.status === "result_proposed") {
        if (m.reviewStatus !== "disputed") throw new HttpishError(409, "Only a disputed result can be changed");
        if (this.chain.enabled && m.proposedAt && Date.now() >= m.proposedAt + config.disputeSecs * 1000) {
          throw new HttpishError(409, "On-chain dispute window has ended");
        }
        await this.chain.overrideResult(m.id, outcome, hash);
        await this.settleDisputeBond(m, m.outcome !== outcome);
      } else {
        await this.chain.proposeResult(m.id, outcome, hash);
        m.proposedAt = Date.now();
      }
      await this.evidence.save(this.evidence.create({ marketId: m.id, hash, raw: evidenceRaw, outcome, reason, createdAt: Date.now() }));
      m.status = "result_proposed";
      m.outcome = outcome;
      m.resolutionReason = reason;
      m.evidenceHash = hash;
      m.reviewStatus = "resolved";
      m.finalizeAt = this.chain.enabled && m.proposedAt ? m.proposedAt + config.disputeSecs * 1000 : Date.now() + this.disputeMs;
      await this.markets.save(m);
      await this.addActivity("result_proposed", `${by === "agent" ? "🤖 Agent proposed" : "Result proposed"}: ${outcome}. ${reason}`, { marketId: m.id, wallet: m.creator, isAgent: by === "agent" });
      this.events.emit({ type: "market", marketId: m.id });
      return this.marketDto(m);
    }
  }

  async challengeCommitment(marketId: string, wallet: string, reason: string) {
    return this.withLock(async () => {
      const m = await this.markets.findOneBy({ id: marketId });
      if (!m || m.templateId !== Template.COMMITMENT) throw new HttpishError(404, "Commitment not found");
      if (m.disputeBy) throw new HttpishError(409, "This result is already disputed");
      if (m.status !== "result_proposed" || !m.finalizeAt || Date.now() >= m.finalizeAt) throw new HttpishError(409, "Dispute window is closed");
      const bond = this.chain.enabled ? 0 : 5_000_000;
      const w = await this.wallet(wallet);
      if (w.balance < bond) throw new HttpishError(402, "Dispute requires 5 test USDC");
      if (bond) await this.wallets.decrement({ wallet }, "balance", bond);
      m.disputeBy = wallet;
      m.disputeReason = reason;
      m.disputeBond = bond;
      m.reviewStatus = "disputed";
      if (!this.chain.enabled) m.finalizeAt = null;
      await this.markets.save(m);
      await this.addActivity("result_proposed", `Result disputed. ${reason}`, { marketId: m.id, wallet });
      this.events.emit({ type: "market", marketId: m.id });
      return this.marketDto(m);
    });
  }

  private async settleDisputeBond(m: MarketEntity, overturned: boolean) {
    if (!m.disputeBond || !m.disputeBy) return;
    await this.wallets.increment({ wallet: overturned ? m.disputeBy : m.creator! }, "balance", m.disputeBond);
    m.disputeBond = 0;
  }

  /**
   * YES or VOID returns the stake to the creator. NO forfeits it to the treasury: if it went to NO
   * holders, a creator holding NO through another wallet would get their own stake back and could
   * fail on purpose for free.
   */
  private async settleCreatorStake(m: MarketEntity, outcome: "YES" | "NO" | "VOID", _positions: PositionEntity[]) {
    if (!m.creator || !m.creatorStake || m.stakeSettled) return;
    if (this.chain.enabled) {
      // Devnet: the stake sits in the keeper-held escrow account; pay it out on-chain.
      try {
        await this.chain.settleStake(m.creator, m.creatorStake, outcome === "NO", `settle stake ${m.id} (${outcome})`);
      } catch (e) {
        this.log.error(`stake settlement for ${m.id} failed; retry by hand: ${(e as Error).message}`);
        return;
      }
    } else if (outcome === "NO") await this.creditTreasury(m.creatorStake);
    else await this.wallets.increment({ wallet: m.creator }, "balance", m.creatorStake);
    m.stakeSettled = true;
    await this.addActivity("finalized", outcome === "NO" ? `Creator stake forfeited to the treasury after NO: ${(m.creatorStake / 1e6).toFixed(2)} test USDC` : `Creator stake returned: ${(m.creatorStake / 1e6).toFixed(2)} test USDC`, { marketId: m.id, wallet: m.creator });
  }

  /** Sim mode: fees and forfeited stakes accrue to a treasury wallet so the ledger always balances. */
  private async creditTreasury(amount: number) {
    if (this.chain.enabled || amount <= 0) return;
    await this.wallet(config.treasuryWallet);
    await this.wallets.increment({ wallet: config.treasuryWallet }, "balance", amount);
  }

  private async finalizeInner(m: MarketEntity) {
    if (m.templateId === Template.COMMITMENT && m.reviewStatus === "disputed") {
      if (!this.chain.enabled) return;
      m.reviewStatus = "resolved";
      await this.addActivity("finalized", "The on-chain dispute window ended without an override. The proposed result remains.", { marketId: m.id });
    }
    await this.chain.finalize(m.id);
    m.status = "finalized";
    const outcome: Side = m.outcome === "YES" ? SIDE_YES : SIDE_NO;
    const positions = await this.positions.findBy({ marketId: m.id });
    if (m.templateId === Template.COMMITMENT) await this.settleCreatorStake(m, m.outcome!, positions);
    const winners = positions.filter((p) => (outcome === SIDE_YES ? p.yesQty : p.noQty) > 0);
    await this.chain.redeemAll(m.id, winners.map((p) => p.wallet), false);
    let paid = 0;
    let fees = 0;
    const now = Date.now();
    for (const p of positions) {
      const { gross, net, fee } = redeemAmounts(p, outcome, config.feeBps);
      fees += gross > 0 ? fee : 0;
      // the call = the side held at settlement (after auto-merge only one side is left)
      if (p.yesQty !== p.noQty) {
        const side = p.yesQty > p.noQty ? SIDE_YES : SIDE_NO;
        await this.calls.save(
          this.calls.create({
            id: `${m.id}:${p.wallet}`,
            marketId: m.id,
            marketNonce: m.marketNonce,
            wallet: p.wallet,
            question: m.question,
            side: side === SIDE_YES ? "YES" : "NO",
            shares: Math.abs(p.yesQty - p.noQty),
            correct: side === outcome,
            pnl: p.received + (gross > 0 ? net : 0) - p.spent,
            isAgent: p.isAgent,
            settledAt: now,
          }),
        );
      }
      if (gross > 0) {
        p.received += net;
        m.vault -= gross;
        paid += net;
        if (!this.chain.enabled) await this.wallets.increment({ wallet: p.wallet }, "balance", net);
      }
      m.totalCostBasis -= p.yesCost + p.noCost;
      p.yesQty = p.noQty = p.yesCost = p.noCost = 0;
      await this.positions.save(p);
    }
    await this.creditTreasury(fees);
    await this.markets.save(m);
    await this.addActivity(
      "finalized",
      `✅ ${m.outcome} — ${m.resolutionReason ?? ""} · ${m.question} · ${winners.length} winner${winners.length === 1 ? "" : "s"} paid ${(paid / 1e6).toFixed(2)} USDC`,
      { marketNonce: m.marketNonce, marketId: m.id },
    );
    this.events.publish({ type: "finalized", marketId: m.id, marketNonce: m.marketNonce, outcome: m.outcome! });
    this.events.emit({ type: "market", marketNonce: m.marketNonce, marketId: m.id });
  }

  private async voidMarketInner(m: MarketEntity, reason: string) {
    await this.chain.voidMarket(m.id, REASON.UNVERIFIABLE);
    m.status = "voided";
    m.resolutionReason = reason;
    m.voidPool = m.vault;
    m.voidBasis = m.totalCostBasis;
    const positions = await this.positions.findBy({ marketId: m.id });
    await this.chain.redeemAll(m.id, positions.filter((p) => p.yesCost + p.noCost > 0).map((p) => p.wallet), true);
    for (const p of positions) {
      const amt = voidRefundAmount(p, m.voidPool, m.voidBasis);
      p.received += amt;
      m.vault -= amt;
      if (!this.chain.enabled && amt > 0) await this.wallets.increment({ wallet: p.wallet }, "balance", amt);
      p.yesQty = p.noQty = p.yesCost = p.noCost = 0;
      await this.positions.save(p);
    }
    await this.markets.save(m);
    if (m.templateId === Template.COMMITMENT) {
      await this.settleCreatorStake(m, "VOID", []);
      await this.settleDisputeBond(m, true);
      await this.markets.save(m);
    }
    await this.addActivity("market_voided", `Market voided — ${reason}. Positions refunded at cost. · ${m.question}`, { marketNonce: m.marketNonce, marketId: m.id });
    this.events.publish({ type: "market_voided", marketId: m.id, marketNonce: m.marketNonce, reason });
    this.events.emit({ type: "market", marketNonce: m.marketNonce, marketId: m.id });
  }

  // =================================================================== DTOs

  marketDto(m: MarketEntity): MarketDto {
    return {
      id: m.id,
      marketNonce: m.marketNonce,
      templateId: m.templateId,
      templateCode: TEMPLATE_CODES[m.templateId as TemplateId] ?? String(m.templateId),
      question: m.question,
      window: m.window,
      rules: m.rules,
      status: m.status,
      onchain: m.onchain,
      address: m.address,
      fairTick: m.fairTick,
      commentary: m.commentary,
      lastPrice: m.lastPrice,
      currentRound: m.currentRound,
      roundEndsAt: m.status === "open" && m.roundOrders > 0 ? m.roundEndsAt : null,
      roundOrders: m.roundOrders,
      closeAt: m.closeAt,
      outcome: m.outcome,
      resolutionReason: m.resolutionReason,
      evidenceHash: m.evidenceHash,
      proposedAt: m.proposedAt,
      finalizeAt: m.finalizeAt,
      matchedVolume: m.matchedVolume,
      createdAt: m.createdAt,
      book: { yes: m.yesBook, no: m.noBook },
      ...(m.templateId === Template.COMMITMENT && m.creator ? { commitment: {
        creator: m.creator,
        category: m.category ?? "Other",
        marketClass: m.marketClass ?? 1,
        resolveBy: m.resolveBy ?? m.closeAt,
        resolutionUrl: m.resolutionUrl ?? null,
        resolutionCriteria: m.resolutionCriteria ?? null,
        entityUrl: m.entityUrl ?? null,
        challengeCode: m.challengeCode ?? null,
        noCap: this.noCap(m),
        aiEvidence: m.aiEvidence ?? null,
        goal: m.goal ?? "",
        target: m.target ?? 0,
        unit: m.unit ?? "",
        progress: m.progress ?? 0,
        evidenceRule: m.evidenceRule ?? "",
        evidenceSource: m.evidenceSource ?? "manual",
        evidenceSyncedAt: m.evidenceSyncedAt ?? null,
        stake: m.creatorStake ?? 0,
        reviewStatus: m.reviewStatus ?? "tracking",
        aiVerdict: m.aiVerdict ?? null,
        aiReason: m.aiReason ?? null,
        aiConfidence: m.aiConfidence ?? null,
        disputeBy: m.disputeBy ?? null,
        disputeReason: m.disputeReason ?? null,
        disputeBond: m.disputeBond ?? 0,
      } } : {}),
    };
  }

  roundDto(r: RoundEntity): RoundDto {
    return {
      marketId: r.marketId,
      round: r.round,
      status: r.status,
      price: r.price,
      volume: r.volume,
      excessSide: r.excessSide as 0 | 1 | 2,
      reason: r.reason,
      orders: r.orders,
      clearedAt: r.clearedAt,
    };
  }

  orderDto(o: OrderEntity, m: MarketEntity | null, w: WalletEntity | null): OrderDto {
    return {
      id: o.id,
      marketId: o.marketId,
      question: m?.question ?? "",
      round: o.round,
      wallet: o.wallet,
      displayName: w ? this.displayName(w) : this.displayName({ wallet: o.wallet, name: null }),
      side: o.side === SIDE_YES ? "YES" : "NO",
      limitTick: o.limitTick,
      qty: o.qty,
      escrow: o.escrow,
      fill: o.fill,
      cost: o.cost,
      refund: o.refund,
      status: o.status,
      isAgent: o.isAgent,
      signature: o.signature,
      createdAt: o.createdAt,
    };
  }

  positionDto(p: PositionEntity, m: MarketEntity | undefined): PositionDto {
    const yesPx = m?.lastPrice ?? m?.fairTick ?? 50;
    const open = m && (m.status === "open" || m.status === "closed" || m.status === "result_proposed" || m.status === "proposed");
    let value = 0;
    if (open) {
      if (m!.status === "result_proposed") value = m!.outcome === "YES" ? p.yesQty : p.noQty;
      else value = Math.floor((p.yesQty * yesPx + p.noQty * (100 - yesPx)) / 100);
    }
    return {
      marketId: p.marketId,
      question: m?.question ?? p.marketId,
      marketNonce: p.marketNonce,
      wallet: p.wallet,
      yesQty: p.yesQty,
      noQty: p.noQty,
      cost: p.yesCost + p.noCost,
      received: p.received,
      spent: p.spent,
      marketStatus: m?.status ?? "expired",
      lastPrice: m?.lastPrice ?? null,
      outcome: m?.outcome ?? null,
      value,
      pnl: p.received + value - p.spent,
    };
  }
}
