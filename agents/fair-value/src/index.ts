/** Market maker for commitment auctions. */
import { resolve } from "node:path";
import { BackrClient, type MarketDto } from "@backr/sdk";
import { signerFromFile } from "@backr/sdk/node";

const API = process.env.API_URL ?? "http://localhost:8787";
const KEY = process.env.FAIR_VALUE_KEYPAIR ?? resolve(import.meta.dirname, "../../../keys/fair-value.json");
const EDGE = Number(process.env.FAIR_VALUE_EDGE ?? 3); // cents below fair on each side
const SIZE = Number(process.env.FAIR_VALUE_SHARES ?? 5); // shares per quote
const MAX_NET = Number(process.env.FAIR_VALUE_MAX_NET ?? 40); // max |YES - NO| shares per market

const api = new BackrClient(API);
const me = signerFromFile(KEY);
const quoted = new Set<string>();
const noted = new Map<string, number>();
const log = (...a: unknown[]) => console.log(new Date().toISOString(), "[FairValue]", ...a);

async function setup() {
  const agents = await api.agents();
  if (!agents.some((a) => a.wallet === me.address)) {
    await api.registerAgent(me, "FairValue", "Quotes both sides of commitment markets around the last clearing price.");
    log("registered as agent", me.address);
  }
  const w = await api.wallet(me.address);
  if (w.usdc < 200 * 1e6) await api.faucet(me.address).catch((e) => log("faucet:", e.message));
}

async function quote(m: MarketDto) {
  const key = `${m.id}:${m.currentRound}`;
  const fair = { tick: m.lastPrice ?? 50, factors: [m.lastPrice == null ? "neutral opening reference" : "last clearing price"] };
  const positions = await api.positions(me.address);
  const pos = positions.find((p) => p.marketId === m.id);
  const net = ((pos?.yesQty ?? 0) - (pos?.noQty ?? 0)) / 1e6;
  const yesTick = Math.max(1, fair.tick - EDGE);
  const noTick = Math.max(1, 100 - fair.tick - EDGE);
  const placed: string[] = [];
  if (net < MAX_NET && !quoted.has(`${key}:YES`)) {
    await api.placeOrder(me, { marketId: m.id, side: "YES", limitTick: yesTick, shares: SIZE });
    quoted.add(`${key}:YES`);
    placed.push(`YES ${yesTick}¢`);
  }
  if (net > -MAX_NET && !quoted.has(`${key}:NO`)) {
    await api.placeOrder(me, { marketId: m.id, side: "NO", limitTick: noTick, shares: SIZE });
    quoted.add(`${key}:NO`);
    placed.push(`NO ${noTick}¢`);
  }
  if (!placed.length) return;
  log(`${m.question} fair ${fair.tick}¢ → ${placed.join(" / ")}`);
  const last = noted.get(m.id) ?? 0;
  if (Date.now() - last > 120_000) {
    noted.set(m.id, Date.now());
    const why = fair.factors.slice(0, 2).join(", ");
    await api.postAgentNote(me, m.id, `Quoting ${placed.join(" / ")} on "${m.question}" — model ${fair.tick}¢ (${why}).`).catch(() => undefined);
  }
}

async function loop() {
  const markets = await api.getLiveMarkets();
  for (const m of markets) {
    // join rounds that humans have started (and seed brand-new markets once they have a price)
    if (m.status !== "open" && m.status !== "proposed") continue;
    if (m.roundEndsAt && m.roundEndsAt - Date.now() < 1500) continue;
    try {
      await quote(m);
    } catch (e) {
      log("quote failed:", (e as Error).message);
    }
  }
}

async function main() {
  log(`wallet ${me.address} → ${API}`);
  // retry until the API is reachable (it may still be starting)
  for (let attempt = 1; ; attempt++) {
    try {
      await setup();
      break;
    } catch (e) {
      log(`setup failed (attempt ${attempt}): ${(e as Error).message}; retrying in 5s`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  for (;;) {
    await loop().catch((e) => log("loop error:", (e as Error).message));
    await new Promise((r) => setTimeout(r, 2000));
  }
}

void main();
