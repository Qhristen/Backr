/**
 * Randomized solvency property test (BACKR_PLAN §6.4) against the pure model of the program.
 * The same scenario is exercised on-chain in `tests/backr.ts` (run in the Solana environment).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MICRO, SIDE_NO, SIDE_YES, type Side } from "./matching.js";
import { SimMarket } from "./simLedger.js";

/** Deterministic PRNG so failures are reproducible. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DUST_BUFFER = 10_000; // 0.01 USDC seeded by the keeper at market creation

function scenario(seed: number, end: "finalize-yes" | "finalize-no" | "void") {
  const rand = rng(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const m = new SimMarket(200, DUST_BUFFER);
  const users = Array.from({ length: 12 }, (_, i) => `u${i}`);
  const rounds = int(3, 12);
  for (let r = 0; r < rounds; r++) {
    const n = int(0, 25);
    for (let i = 0; i < n; i++) {
      const side: Side = rand() < 0.5 ? SIDE_YES : SIDE_NO;
      // odd quantities on purpose, to exercise rounding
      const qty = int(1, 50) * MICRO + int(0, 999_999);
      m.placeOrder(users[int(0, users.length - 1)]!, side, int(1, 99), qty);
    }
    if (rand() < 0.15) m.voidRound();
    else m.clear();
    // claim a random subset each round, the rest later
    for (const o of m.orders) if (!o.claimed && m.results.has(o.round) && rand() < 0.5) m.claim(o);
    m.assertSolvent();
  }
  m.close();
  for (const o of m.orders) if (!o.claimed) m.claim(o);
  m.assertSolvent();
  if (end === "void") {
    m.voidMarket();
    for (const u of users) m.refundVoid(u);
  } else {
    m.finalize(end === "finalize-yes" ? SIDE_YES : SIDE_NO);
    for (const u of users) m.redeem(u);
  }
  // conservation: everything paid in is paid out, kept as fee, or left as dust in the vault
  assert.equal(m.paidIn + DUST_BUFFER, m.paidOut + m.treasury + m.vault);
  assert.ok(m.vault >= 0);
  // the winning side is fully redeemed; losing shares stay outstanding (worthless)
  if (end !== "finalize-no") assert.equal(m.totalYes, 0);
  if (end !== "finalize-yes") assert.equal(m.totalNo, 0);
  return m;
}

describe("randomized solvency", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const end = seed % 3 === 0 ? "void" : seed % 3 === 1 ? "finalize-yes" : "finalize-no";
    it(`seed ${seed} (${end})`, () => {
      scenario(seed, end);
    });
  }

  it("leaves at most the dust buffer plus rounding in the vault", () => {
    let maxLeft = 0;
    for (let seed = 1000; seed < 1100; seed++) maxLeft = Math.max(maxLeft, scenario(seed, "finalize-yes").vault);
    // leftovers are rounding dust (ceil on costs) — tiny compared with the volumes traded
    assert.ok(maxLeft < DUST_BUFFER + 5_000, `left ${maxLeft}`);
  });
});
