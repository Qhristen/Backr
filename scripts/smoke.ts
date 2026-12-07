/**
 * End-to-end smoke test against a running API (sim or solana mode):
 * a creator publishes a commitment, then two wallets place opposing orders.
 *
 * Usage: API_URL=http://localhost:8787 pnpm smoke
 */
import { KeypairSigner, BackrClient, formatUsdc } from "../packages/sdk/dist/index.js";

const api = new BackrClient(process.env.API_URL ?? "http://localhost:8787");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const cfg = await api.config();
  console.log(`mode=${cfg.mode} round=${cfg.roundSecs}s`);
  const alice = KeypairSigner.generate();
  const bob = KeypairSigner.generate();
  const creator = KeypairSigner.generate();
  await api.faucet(alice.address);
  await api.faucet(bob.address);
  await api.faucet(creator.address);
  console.log("faucet ok:", formatUsdc((await api.wallet(alice.address)).usdc), "USDC each");
  const draft = await api.draftCommitment({ goal: "Publish one public project update", target: 1, unit: "posts", deadline: Date.now() + 86_400_000, evidenceRule: "A dated public post with a working HTTPS link" });
  const market = await api.createCommitment(creator, { ...draft, category: "Building", evidenceSource: "manual", stake: cfg.mode === "sim" ? 10_000_000 : 0 });
  console.log(`market: ${market.question} (${market.window}) fair=${market.fairTick}¢ status=${market.status}`);

  const a = await api.placeOrder(alice, { marketId: market.id, side: "YES", limitTick: market.fairTick + 3, shares: 10 });
  const b = await api.placeOrder(bob, { marketId: market.id, side: "NO", limitTick: 100 - market.fairTick + 3, shares: 10 });
  console.log("orders placed:", a.order?.status, b.order?.status);

  for (let i = 0; i < 60; i++) {
    const os = await api.orders({ marketId: market.id });
    if (os.length >= 2 && os.every((o) => o.status !== "open")) break;
    await sleep(1000);
  }
  const orders = await api.orders({ marketId: market.id });
  for (const o of orders) console.log(`  ${o.side} @${o.limitTick}¢ → ${o.status} fill=${o.fill / 1e6} cost=${formatUsdc(o.cost)} refund=${formatUsdc(o.refund)}`);
  const rounds = await api.rounds(market.id);
  console.log("rounds:", rounds.map((r) => `${r.status}@${r.price}¢ vol=${r.volume / 1e6}`).join(", "));
  const pa = await api.positions(alice.address);
  const pb = await api.positions(bob.address);
  console.log("alice:", pa.map((p) => `YES ${p.yesQty / 1e6} NO ${p.noQty / 1e6}`).join("; "), "balance", formatUsdc((await api.wallet(alice.address)).usdc));
  console.log("bob:  ", pb.map((p) => `YES ${p.yesQty / 1e6} NO ${p.noQty / 1e6}`).join("; "), "balance", formatUsdc((await api.wallet(bob.address)).usdc));
  const ok = orders.some((o) => o.fill > 0) || orders.every((o) => o.status === "voided");
  if (!ok) throw new Error("orders were not filled");
  console.log("SMOKE OK");
}

main().catch((e) => {
  console.error("SMOKE FAILED:", e.message);
  process.exit(1);
});
