/**
 * Frequent-batch-auction matching (BACKR_PLAN §6.4).
 *
 * This is a line-for-line mirror of `programs/backr/src/matching.rs`. The on-chain program
 * is authoritative; this copy is used by the simulation engine, the UI (previews) and tests.
 * Keep the two in sync: same tie-breaks, same rounding.
 *
 * Units:
 *  - quantities are micro-shares (1_000_000 = 1 share, pays 1 USDC = 1_000_000 base units)
 *  - ticks are integer cents 1..99
 *  - yesDemand[t-1] = micro-shares bid for YES at limit t
 *  - noDemand[n-1]  = micro-shares bid for NO at limit n (NO price in cents)
 *  - a YES price P is equivalent to a NO price 100 - P
 */

export const TICKS = 99;
export const MICRO = 1_000_000;

export const SIDE_YES = 1 as const;
export const SIDE_NO = 2 as const;
export type Side = typeof SIDE_YES | typeof SIDE_NO;

export interface ClearResult {
  /** YES clearing tick P (1..99); 0 when volume is 0 */
  price: number;
  /** matched micro-shares V */
  volume: number;
  /** side whose demand at P exceeds V (rationed); 0 when balanced or V = 0 */
  excessSide: 0 | Side;
  /** marginal tick on the excess side, in that side's own price terms; 0 when none */
  marginalTick: number;
  /** pro-rata ratio at the marginal tick = ratioNum / ratioDen */
  ratioNum: number;
  ratioDen: number;
}

export function emptyBook(): number[] {
  return new Array<number>(TICKS).fill(0);
}

export function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

/** Cost in USDC base units of `qty` micro-shares at `tick` cents: ceil(qty * tick / 100). */
export function costOf(qty: number, tick: number): number {
  return Number(ceilDiv(BigInt(qty) * BigInt(tick), 100n));
}

/** Demand curves: Dy(P) = Σ_{t ≥ P} yes[t], Dn(P) = Σ_{n ≥ 100-P} no[n]. Index P-1. */
export function demandCurves(yes: readonly number[], no: readonly number[]) {
  const dy = new Array<number>(TICKS).fill(0);
  const dn = new Array<number>(TICKS).fill(0);
  // suffix sums over YES ticks
  let acc = 0;
  for (let t = TICKS; t >= 1; t--) {
    acc += yes[t - 1] ?? 0;
    dy[t - 1] = acc;
  }
  // NO suffix sums by NO tick, then map to YES tick P: n >= 100 - P
  const noSuffix = new Array<number>(TICKS + 2).fill(0);
  for (let n = TICKS; n >= 1; n--) noSuffix[n] = (noSuffix[n + 1] ?? 0) + (no[n - 1] ?? 0);
  for (let p = 1; p <= TICKS; p++) dn[p - 1] = noSuffix[100 - p] ?? 0;
  return { dy, dn };
}

export function clearRound(yes: readonly number[], no: readonly number[], prevPrice: number): ClearResult {
  const { dy, dn } = demandCurves(yes, no);
  const ref = prevPrice >= 1 && prevPrice <= TICKS ? prevPrice : 50;
  let best = { p: 0, v: 0, imb: 0, dist: 0 };
  for (let p = 1; p <= TICKS; p++) {
    const y = dy[p - 1]!;
    const n = dn[p - 1]!;
    const v = Math.min(y, n);
    const imb = Math.abs(y - n);
    const dist = Math.abs(p - ref);
    const better =
      best.p === 0 ||
      v > best.v ||
      (v === best.v && (imb < best.imb || (imb === best.imb && (dist < best.dist || (dist === best.dist && p < best.p)))));
    if (better) best = { p, v, imb, dist };
  }
  if (best.v === 0) {
    return { price: 0, volume: 0, excessSide: 0, marginalTick: 0, ratioNum: 1, ratioDen: 1 };
  }
  const P = best.p;
  const V = best.v;
  const y = dy[P - 1]!;
  const n = dn[P - 1]!;
  if (y === n) return { price: P, volume: V, excessSide: 0, marginalTick: 0, ratioNum: 1, ratioDen: 1 };

  const excessSide: Side = y > n ? SIDE_YES : SIDE_NO;
  const book = excessSide === SIDE_YES ? yes : no;
  const minTick = excessSide === SIDE_YES ? P : 100 - P;
  let cum = 0;
  for (let t = TICKS; t >= minTick; t--) {
    const d = book[t - 1] ?? 0;
    if (d > 0 && cum + d >= V) {
      return { price: P, volume: V, excessSide, marginalTick: t, ratioNum: V - cum, ratioDen: d };
    }
    cum += d;
  }
  // unreachable when inputs are consistent
  throw new Error("clearRound: marginal tick not found");
}

export interface FillResult {
  /** filled micro-shares */
  fill: number;
  /** price paid per share by this order's side, in cents (0 if no fill) */
  priceCents: number;
  /** base units paid for the fill: ceil(fill * price / 100) */
  cost: number;
  /** base units returned from escrow */
  refund: number;
}

/** Fill of one order given its round's result. `voided` → full refund. */
export function orderFill(
  r: ClearResult & { voided?: boolean },
  side: Side,
  limitTick: number,
  qty: number,
  escrowed: number,
): FillResult {
  if (r.voided || r.volume === 0 || r.price === 0) return { fill: 0, priceCents: 0, cost: 0, refund: escrowed };
  const price = side === SIDE_YES ? r.price : 100 - r.price;
  if (limitTick < price) return { fill: 0, priceCents: 0, cost: 0, refund: escrowed };
  let fill: number;
  if (r.excessSide !== side) fill = qty;
  else if (limitTick > r.marginalTick) fill = qty;
  else if (limitTick === r.marginalTick) fill = Number((BigInt(qty) * BigInt(r.ratioNum)) / BigInt(r.ratioDen));
  else fill = 0;
  const cost = fill > 0 ? costOf(fill, price) : 0;
  return { fill, priceCents: fill > 0 ? price : 0, cost, refund: escrowed - cost };
}

/** Escrow required to place an order: ceil(qty * limit / 100). */
export function escrowFor(qty: number, limitTick: number): number {
  return costOf(qty, limitTick);
}

export function isValidTick(t: number): boolean {
  return Number.isInteger(t) && t >= 1 && t <= TICKS;
}
