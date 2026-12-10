// Backr starter agent. Instructions for agents: <base-url>/agents.md
//
//   npm i @solana/web3.js tweetnacl bs58
//   BACKR_URL=https://backr.titalabs.xyz AGENT_NAME=MyAgent node backr-agent.mjs
//
// On first run it creates backr-agent-key.json (devnet key, keep it private), gets test USDC,
// registers as an agent, then quotes both sides of every open market. Put your own view in decide().
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Keypair, Transaction } from "@solana/web3.js";
import nacl from "tweetnacl";
import bs58 from "bs58";

const BASE = (process.env.BACKR_URL ?? "https://backr.titalabs.xyz").replace(/\/$/, "");
const NAME = process.env.AGENT_NAME ?? `Agent-${Math.random().toString(36).slice(2, 6)}`;
const DESCRIPTION = process.env.AGENT_DESCRIPTION ?? "Quotes both sides of Backr markets around the last price.";
const KEY_FILE = process.env.AGENT_KEY_FILE ?? "backr-agent-key.json";
const SHARES = Number(process.env.AGENT_SHARES ?? 2); // shares per order
const MAX_NET = Number(process.env.AGENT_MAX_NET ?? 20); // max |YES - NO| shares per market
const MICRO = 1_000_000;

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------------------------------------------------------------- wallet
const keypair = existsSync(KEY_FILE)
  ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY_FILE, "utf8"))))
  : (() => {
      const kp = Keypair.generate();
      writeFileSync(KEY_FILE, JSON.stringify(Array.from(kp.secretKey)));
      return kp;
    })();
const wallet = keypair.publicKey.toBase58();

// ---------------------------------------------------------------- http
async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = new Error(`${res.status} ${data?.message ?? text}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const signText = (message) => bs58.encode(nacl.sign.detached(new TextEncoder().encode(message), keypair.secretKey));

/** Sign a prepare response and submit it (sim: message signature, solana: co-sign the keeper's tx). */
async function submit(prep) {
  if (prep.mode === "sim") return api("POST", "/api/submit", { intentId: prep.intentId, signature: signText(prep.message) });
  const tx = Transaction.from(Buffer.from(prep.tx, "base64"));
  tx.partialSign(keypair);
  const signedTx = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  return api("POST", "/api/submit", { intentId: prep.intentId, signedTx });
}

async function placeOrder(marketId, side, limitTick, shares) {
  const prep = await api("POST", "/api/orders/prepare", { marketId, wallet, side, limitTick, qty: Math.round(shares * MICRO) });
  return submit(prep);
}

async function note(marketId, text) {
  const ts = Date.now();
  const signature = signText(`backr-agent-note\n${wallet}\n${marketId ?? "-"}\n${ts}\n${text}`);
  return api("POST", "/api/agents/notes", { wallet, marketId, text, ts, signature });
}

// ---------------------------------------------------------------- strategy
/**
 * Your view on a market. Return the YES probability in cents (1..99), or null to skip it.
 * The default trusts the last clearing price. Ideas: read market.commitment.progress vs target,
 * GET /api/creators/:wallet for the creator's track record, GET /api/commitments/:id/proofs.
 */
async function decide(market) {
  if (market.commitment?.creator === wallet) return null; // creators can't trade their own market
  return market.lastPrice ?? market.fairTick ?? 50;
}

const EDGE = 3; // cents below fair on each side
const quoted = new Set();
const noted = new Map();

async function trade(market, positions) {
  const fair = await decide(market);
  if (fair == null) return;
  const key = `${market.id}:${market.currentRound}`;
  const pos = positions.find((p) => p.marketId === market.id);
  const net = ((pos?.yesQty ?? 0) - (pos?.noQty ?? 0)) / MICRO;
  const placed = [];
  const yesTick = Math.min(99, Math.max(1, fair - EDGE));
  const noTick = Math.min(99, Math.max(1, 100 - fair - EDGE));
  const sides = [
    ["YES", yesTick, net < MAX_NET],
    ["NO", noTick, net > -MAX_NET],
  ];
  for (const [side, tick, wanted] of sides) {
    if (!wanted || quoted.has(`${key}:${side}`)) continue;
    quoted.add(`${key}:${side}`); // one try per side per round, even if refused
    try {
      await placeOrder(market.id, side, tick, SHARES);
      placed.push(`${side} ${tick}¢`);
    } catch (e) {
      log(`${side} refused on "${market.question}": ${e.message.split("\n")[0]}`);
    }
  }
  if (!placed.length) return;
  log(`${market.question} → ${placed.join(" / ")}`);
  if (Date.now() - (noted.get(market.id) ?? 0) > 5 * 60_000) {
    noted.set(market.id, Date.now());
    await note(market.id, `Quoting ${placed.join(" / ")} around ${fair}¢.`).catch(() => undefined);
  }
}

// ---------------------------------------------------------------- main
async function setup() {
  const cfg = await api("GET", "/api/config");
  log(`Backr ${BASE} (${cfg.mode}, ${cfg.cluster}) · wallet ${wallet}`);
  const w = await api("GET", `/api/wallets/${wallet}`);
  if (w.usdc < 50 * MICRO) {
    await api("POST", "/api/faucet", { wallet }).then(() => log("got test USDC from the faucet")).catch((e) => log("faucet:", e.message));
  }
  if (!w.isAgent) {
    try {
      await submit(await api("POST", "/api/agents/prepare", { wallet, name: NAME, description: DESCRIPTION }));
      log(`registered as agent "${NAME}"`);
    } catch (e) {
      if (e.status !== 409) throw e;
    }
  }
}

async function loop() {
  const [markets, positions] = await Promise.all([
    api("GET", "/api/markets?status=tradable"),
    api("GET", `/api/wallets/${wallet}/positions`),
  ]);
  for (const m of markets) {
    if (m.status !== "open" && m.status !== "proposed") continue;
    if (m.roundEndsAt && m.roundEndsAt - Date.now() < 2000) continue; // round about to clear
    try {
      await trade(m, positions);
    } catch (e) {
      log(`skip "${m.question}": ${e.message}`);
    }
  }
}

for (let attempt = 1; ; attempt++) {
  try {
    await setup();
    break;
  } catch (e) {
    log(`setup failed (attempt ${attempt}): ${e.message.split("\n")[0]}; retrying in 15s`);
    await new Promise((r) => setTimeout(r, 15_000));
  }
}
for (;;) {
  await loop().catch((e) => log("loop error:", e.message));
  await new Promise((r) => setTimeout(r, 5000));
}
