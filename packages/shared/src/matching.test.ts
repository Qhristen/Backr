import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MICRO, SIDE_NO, SIDE_YES, clearRound, costOf, emptyBook, orderFill } from "./matching.js";

const S = MICRO; // one share

function book(entries: Array<[number, number]>) {
  const b = emptyBook();
  for (const [tick, shares] of entries) b[tick - 1]! += shares * S;
  return b;
}

describe("clearRound", () => {
  it("returns zero volume for an empty book", () => {
    const r = clearRound(emptyBook(), emptyBook(), 0);
    assert.equal(r.volume, 0);
    assert.equal(r.price, 0);
  });

  it("returns zero volume when bids do not cross", () => {
    // YES pays at most 30, NO pays at most 60 → 30 + 60 < 100
    const r = clearRound(book([[30, 10]]), book([[60, 10]]), 0);
    assert.equal(r.volume, 0);
  });

  it("matches a simple crossing pair and picks the price closest to 50 among ties", () => {
    // YES 40, NO 70 → any P in [30, 40] matches 10; closest to 50 is 40
    const r = clearRound(book([[40, 10]]), book([[70, 10]]), 0);
    assert.equal(r.volume, 10 * S);
    assert.equal(r.price, 40);
    assert.equal(r.excessSide, 0);
  });

  it("uses the previous price as reference for tie-breaks", () => {
    const r = clearRound(book([[40, 10]]), book([[70, 10]]), 32);
    assert.equal(r.price, 32);
  });

  it("maximises volume, then minimises imbalance", () => {
    // YES: 10@60, 10@50 ; NO: 15@55 (YES-equivalent 45)
    // P in [46..50]: Dy=20, Dn=15 → V=15; P in (50,55]? Dn requires P >= 45 → Dn=15 for P>=45.
    const r = clearRound(book([[60, 10], [50, 10]]), book([[55, 15]]), 0);
    assert.equal(r.volume, 15 * S);
    assert.ok(r.price >= 45 && r.price <= 50, `price ${r.price}`);
    assert.equal(r.excessSide, SIDE_YES);
    // best YES (60) fully filled (10), marginal tick 50 gets 5 of 10
    assert.equal(r.marginalTick, 50);
    assert.equal(r.ratioNum, 5 * S);
    assert.equal(r.ratioDen, 10 * S);
  });

  it("rations the NO side when NO is in excess", () => {
    const r = clearRound(book([[50, 4]]), book([[60, 10], [55, 10]]), 0);
    assert.equal(r.volume, 4 * S);
    assert.equal(r.excessSide, SIDE_NO);
    assert.equal(r.marginalTick, 60);
  });
});

describe("orderFill", () => {
  const r = clearRound(book([[60, 10], [50, 10]]), book([[55, 15]]), 0);

  it("fully fills the non-excess side at the uniform price", () => {
    const qty = 15 * S;
    const esc = costOf(qty, 55);
    const f = orderFill(r, SIDE_NO, 55, qty, esc);
    assert.equal(f.fill, qty);
    assert.equal(f.priceCents, 100 - r.price);
    assert.equal(f.cost, costOf(qty, 100 - r.price));
    assert.equal(f.refund, esc - f.cost);
    assert.ok(f.refund >= 0);
  });

  it("fully fills better-than-marginal and pro-rates the marginal tick", () => {
    const best = orderFill(r, SIDE_YES, 60, 10 * S, costOf(10 * S, 60));
    assert.equal(best.fill, 10 * S);
    const marginal = orderFill(r, SIDE_YES, 50, 10 * S, costOf(10 * S, 50));
    assert.equal(marginal.fill, 5 * S);
    // price improvement: paid the uniform price, not the limit
    assert.equal(best.cost, costOf(10 * S, r.price));
  });

  it("does not fill orders priced through the clearing price", () => {
    const f = orderFill(r, SIDE_YES, 20, 10 * S, costOf(10 * S, 20));
    assert.equal(f.fill, 0);
    assert.equal(f.refund, costOf(10 * S, 20));
  });

  it("refunds everything in a voided round", () => {
    const f = orderFill({ ...r, voided: true }, SIDE_YES, 60, 10 * S, 123);
    assert.deepEqual(f, { fill: 0, priceCents: 0, cost: 0, refund: 123 });
  });

  it("fills sum to the matched volume on the non-excess side and never exceed it on the excess side", () => {
    const yesFills = [orderFill(r, SIDE_YES, 60, 10 * S, 0).fill, orderFill(r, SIDE_YES, 50, 10 * S, 0).fill];
    assert.equal(yesFills.reduce((a, b) => a + b, 0), r.volume);
  });
});
