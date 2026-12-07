/**
 * Pure accounting rules for positions, mirroring `programs/backr` (claim_fill auto-merge, redeem,
 * claim_void_refund), plus `SimMarket`: an in-memory model of one on-chain market including its vault.
 * `SimMarket` backs the randomized solvency test and documents the program's expected behaviour.
 */
import {
  type ClearResult,
  type Side,
  SIDE_NO,
  SIDE_YES,
  TICKS,
  clearRound,
  emptyBook,
  escrowFor,
  isValidTick,
  orderFill,
} from "./matching.js";

export interface PositionState {
  yesQty: number;
  noQty: number;
  /** base units paid for currently held shares (cost basis, used for void refunds) */
  yesCost: number;
  noCost: number;
}

export function emptyPosition(): PositionState {
  return { yesQty: 0, noQty: 0, yesCost: 0, noCost: 0 };
}

/** Credit a fill, then auto-merge YES/NO pairs into USDC 1:1 (no fee). Returns base units paid out. */
export function creditFill(pos: PositionState, side: Side, fill: number, cost: number): { pairs: number } {
  if (side === SIDE_YES) {
    pos.yesQty += fill;
    pos.yesCost += cost;
  } else {
    pos.noQty += fill;
    pos.noCost += cost;
  }
  const pairs = Math.min(pos.yesQty, pos.noQty);
  if (pairs > 0) {
    pos.yesCost -= Number((BigInt(pos.yesCost) * BigInt(pairs)) / BigInt(pos.yesQty));
    pos.noCost -= Number((BigInt(pos.noCost) * BigInt(pairs)) / BigInt(pos.noQty));
    pos.yesQty -= pairs;
    pos.noQty -= pairs;
  }
  return { pairs };
}

/** Winning shares pay 1 base unit per micro-share, minus fee_bps to the treasury. */
export function redeemAmounts(pos: PositionState, outcome: Side, feeBps: number): { gross: number; fee: number; net: number } {
  const gross = outcome === SIDE_YES ? pos.yesQty : pos.noQty;
  const fee = Number((BigInt(gross) * BigInt(feeBps)) / 10_000n);
  return { gross, fee, net: gross - fee };
}

/**
 * Void refund: cost basis scaled by pool/basis snapshotted at `void_market` (all orders claimed).
 * Full refund unless some users already exited at a profit via merges, then a pro-rata haircut.
 * (Refunding raw cost basis is NOT solvent once merges have happened — see solvency.test.ts.)
 */
export function voidRefundAmount(pos: PositionState, voidPool: number, voidBasis: number): number {
  const basis = pos.yesCost + pos.noCost;
  if (voidBasis === 0 || basis === 0) return 0;
  if (voidPool >= voidBasis) return basis;
  return Number((BigInt(basis) * BigInt(voidPool)) / BigInt(voidBasis));
}

export function costBasis(pos: PositionState): number {
  return pos.yesCost + pos.noCost;
}

// ---------------------------------------------------------------------------------------------

export interface SimOrder {
  id: number;
  user: string;
  round: number;
  side: Side;
  limit: number;
  qty: number;
  escrowed: number;
  claimed: boolean;
}

export type SimRoundResult = ClearResult & { voided: boolean };

/** In-memory model of a single market account + vault. Throws on any rule violation. */
export class SimMarket {
  status: "open" | "closed" | "finalized" | "voided" = "open";
  round = 0;
  lastPrice = 0;
  yes = emptyBook();
  no = emptyBook();
  vault: number;
  totalYes = 0;
  totalNo = 0;
  outcome: Side | null = null;
  treasury = 0;
  /** Σ cost basis over all positions (mirrors Market.total_cost_basis) */
  totalCostBasis = 0;
  voidPool = 0;
  voidBasis = 0;
  readonly orders: SimOrder[] = [];
  readonly results = new Map<number, SimRoundResult>();
  readonly positions = new Map<string, PositionState>();
  /** USDC paid out to users (refunds, merges, redemptions) */
  paidOut = 0;
  /** USDC paid in by users (escrow) */
  paidIn = 0;
  private nextId = 1;

  constructor(
    readonly feeBps: number,
    readonly dustBuffer: number,
  ) {
    this.vault = dustBuffer;
  }

  placeOrder(user: string, side: Side, limit: number, qty: number): SimOrder {
    if (this.status !== "open") throw new Error("MarketNotOpen");
    if (!isValidTick(limit)) throw new Error("InvalidTick");
    if (qty <= 0) throw new Error("QtyTooLarge");
    const escrowed = escrowFor(qty, limit);
    const book = side === SIDE_YES ? this.yes : this.no;
    book[limit - 1]! += qty;
    this.vault += escrowed;
    this.paidIn += escrowed;
    const o: SimOrder = { id: this.nextId++, user, round: this.round, side, limit, qty, escrowed, claimed: false };
    this.orders.push(o);
    return o;
  }

  clear(): SimRoundResult {
    if (this.status !== "open") throw new Error("MarketNotOpen");
    const r = { ...clearRound(this.yes, this.no, this.lastPrice), voided: false };
    if (r.volume > 0) this.lastPrice = r.price;
    this.results.set(this.round, r);
    this.advance();
    return r;
  }

  voidRound(): void {
    if (this.status !== "open") throw new Error("MarketNotOpen");
    this.results.set(this.round, { price: 0, volume: 0, excessSide: 0, marginalTick: 0, ratioNum: 1, ratioDen: 1, voided: true });
    this.advance();
  }

  private advance() {
    this.yes = emptyBook();
    this.no = emptyBook();
    this.round++;
  }

  close() {
    this.status = "closed";
  }

  position(user: string): PositionState {
    let p = this.positions.get(user);
    if (!p) {
      p = emptyPosition();
      this.positions.set(user, p);
    }
    return p;
  }

  private pay(amount: number) {
    if (amount < 0) throw new Error("negative payout");
    if (amount > this.vault) throw new Error(`vault insolvent: pay ${amount} > vault ${this.vault}`);
    this.vault -= amount;
    this.paidOut += amount;
  }

  claim(o: SimOrder): { fill: number; refund: number; pairs: number } {
    if (o.claimed) throw new Error("AlreadyClaimed");
    const r = this.results.get(o.round);
    if (!r) throw new Error("RoundNotCleared");
    const f = orderFill(r, o.side, o.limit, o.qty, o.escrowed);
    const pos = this.position(o.user);
    if (o.side === SIDE_YES) this.totalYes += f.fill;
    else this.totalNo += f.fill;
    const before = costBasis(pos);
    const { pairs } = creditFill(pos, o.side, f.fill, f.cost);
    this.totalCostBasis += costBasis(pos) - before;
    this.totalYes -= pairs;
    this.totalNo -= pairs;
    o.claimed = true;
    this.pay(f.refund + pairs);
    return { fill: f.fill, refund: f.refund, pairs };
  }

  finalize(outcome: Side) {
    if (this.status !== "closed") throw new Error("MarketNotClosed");
    this.status = "finalized";
    this.outcome = outcome;
  }

  voidMarket() {
    if (this.status === "finalized") throw new Error("already finalized");
    if (this.status === "open") throw new Error("MarketStillOpen");
    if (this.orders.some((o) => !o.claimed)) throw new Error("UnclaimedOrders");
    this.status = "voided";
    this.voidPool = this.vault;
    this.voidBasis = this.totalCostBasis;
  }

  redeem(user: string): number {
    if (this.status !== "finalized" || !this.outcome) throw new Error("NotFinalized");
    const pos = this.position(user);
    const { gross, fee, net } = redeemAmounts(pos, this.outcome, this.feeBps);
    if (this.outcome === SIDE_YES) this.totalYes -= gross;
    else this.totalNo -= gross;
    this.totalCostBasis -= costBasis(pos);
    pos.yesQty = pos.noQty = pos.yesCost = pos.noCost = 0;
    this.pay(net);
    if (fee > this.vault) throw new Error("vault insolvent (fee)");
    this.vault -= fee;
    this.treasury += fee;
    return net;
  }

  refundVoid(user: string): number {
    if (this.status !== "voided") throw new Error("NotVoided");
    const pos = this.position(user);
    const amt = voidRefundAmount(pos, this.voidPool, this.voidBasis);
    this.totalYes -= pos.yesQty;
    this.totalNo -= pos.noQty;
    pos.yesQty = pos.noQty = pos.yesCost = pos.noCost = 0;
    this.pay(amt);
    return amt;
  }

  /** Escrow still held for unclaimed orders. */
  unclaimedEscrow(): number {
    return this.orders.filter((o) => !o.claimed).reduce((s, o) => s + o.escrowed, 0);
  }

  /**
   * Solvency invariant: the vault covers (a) refunds owed to unclaimed orders, (b) escrow of orders
   * in the still-open round, and (c) the larger side of all shares outstanding, counting the fills
   * that unclaimed orders will receive when claimed.
   */
  assertSolvent() {
    let refunds = 0;
    let pendingYes = 0;
    let pendingNo = 0;
    for (const o of this.orders) {
      if (o.claimed) continue;
      const r = this.results.get(o.round);
      if (!r) {
        refunds += o.escrowed;
        continue;
      }
      const f = orderFill(r, o.side, o.limit, o.qty, o.escrowed);
      refunds += f.refund;
      if (o.side === SIDE_YES) pendingYes += f.fill;
      else pendingNo += f.fill;
    }
    const need = refunds + Math.max(this.totalYes + pendingYes, this.totalNo + pendingNo);
    if (this.vault < need) {
      throw new Error(`insolvent: vault ${this.vault} < required ${need}`);
    }
  }
}

export { SIDE_NO, SIDE_YES, TICKS };
