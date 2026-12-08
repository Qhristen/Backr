/**
 * Seed the live devnet deployment with six realistic markets at different stages.
 *
 *   tsx scripts/seed-devnet.mts init   generate keys/seed-wallets.json (a funding wallet + 9 personas),
 *                                      airdrop devnet SOL to the funding wallet, mint it test USDC through the
 *                                      API faucet, and send each persona their USDC from it
 *   tsx scripts/seed-devnet.mts run    create the markets, trade them over several rounds, add progress and
 *                                      comments, then close one into review and settle one as YES
 *
 * Env: API_URL (default https://backr.titalabs.xyz), RPC_URL, ADMIN_TOKEN (for the settled market),
 *      USDC_MINT. Personas never need SOL: the keeper pays their fees.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(`${ROOT}/services/api/package.json`);
const web3 = req("@solana/web3.js");
const spl = req("@solana/spl-token");
const { KeypairSigner, BackrClient } = await import(pathToFileURL(`${ROOT}/packages/sdk/dist/index.js`).href);

const API = process.env.API_URL ?? "https://backr.titalabs.xyz";
const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const MINT = new web3.PublicKey(process.env.USDC_MINT ?? "HZY2z1bT452s11dRYDxpbr8vieTCQFMnCBoPVxGyPHKo");
const WALLETS = `${ROOT}/keys/seed-wallets.json`;
const PERSONAS = ["maya", "dev", "kofi", "lena", "sam", "ines", "theo", "ravi", "june"] as const;
type Persona = (typeof PERSONAS)[number];

const api = new BackrClient(API);
const conn = new web3.Connection(RPC, "confirmed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

function loadWallets() {
  if (!existsSync(WALLETS)) throw new Error(`run "init" first (${WALLETS} is missing)`);
  const raw = JSON.parse(readFileSync(WALLETS, "utf8")) as Record<string, number[]>;
  const kp = (k: string) => web3.Keypair.fromSecretKey(Uint8Array.from(raw[k]!));
  return { funder: kp("funder"), personas: Object.fromEntries(PERSONAS.map((p) => [p, kp(p)])) as Record<Persona, any> };
}

// ------------------------------------------------------------------ init: wallets and funding
async function init() {
  if (!existsSync(WALLETS)) {
    const all: Record<string, number[]> = { funder: Array.from(web3.Keypair.generate().secretKey) };
    for (const p of PERSONAS) all[p] = Array.from(web3.Keypair.generate().secretKey);
    writeFileSync(WALLETS, JSON.stringify(all, null, 1), { mode: 0o600 });
    log(`generated ${WALLETS}`);
  }
  const { funder, personas } = loadWallets();
  log(`funding wallet ${funder.publicKey.toBase58()}`);

  let sol = await conn.getBalance(funder.publicKey);
  if (sol < 0.2e9) {
    try {
      const sig = await conn.requestAirdrop(funder.publicKey, 1e9);
      await conn.confirmTransaction(sig, "confirmed");
      sol = await conn.getBalance(funder.publicKey);
    } catch (e) {
      log(`airdrop failed (${(e as Error).message.slice(0, 120)}).`);
      log(`fund ${funder.publicKey.toBase58()} with ~0.5 devnet SOL at https://faucet.solana.com, then run init again`);
      process.exit(2);
    }
  }
  log(`funding wallet SOL: ${sol / 1e9}`);

  // Test USDC: the API faucet mints 100 per call (up to 1000 per wallet).
  const funderAta = spl.getAssociatedTokenAddressSync(MINT, funder.publicKey);
  const usdc = async () => { try { return Number((await spl.getAccount(conn, funderAta)).amount); } catch { return 0; } };
  while ((await usdc()) < 900e6) { await api.faucet(funder.publicKey.toBase58()); await sleep(1500); }
  log(`funding wallet USDC: ${(await usdc()) / 1e6}`);

  // Send each persona 100 test USDC (the funding wallet pays the fees and their token accounts' rent).
  for (const p of PERSONAS) {
    const owner = personas[p].publicKey;
    const ata = spl.getAssociatedTokenAddressSync(MINT, owner);
    let have = 0;
    try { have = Number((await spl.getAccount(conn, ata)).amount); } catch { /* new account */ }
    if (have >= 90e6) { log(`${p} already has ${have / 1e6} USDC`); continue; }
    const tx = new web3.Transaction().add(
      spl.createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, ata, owner, MINT),
      spl.createTransferInstruction(funderAta, ata, funder.publicKey, 100e6 - have),
    );
    const sig = await web3.sendAndConfirmTransaction(conn, tx, [funder]);
    log(`${p} ${owner.toBase58()} funded with ${(100e6 - have) / 1e6} USDC (${sig.slice(0, 12)}…)`);
  }
  log("init done");
}

// ------------------------------------------------------------------ run: markets and activity
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const code = () => "BKR-" + Array.from({ length: 5 }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join("");
const HACKATHON_CODE = process.env.HACKATHON_CODE ?? "BKR-PRDM6";
const ENTRY_URL = "https://raw.githubusercontent.com/Qhristen/Backr/feat/agent-markets-playground/README.md";

async function run() {
  const { personas } = loadWallets();
  const s = Object.fromEntries(PERSONAS.map((p) => [p, KeypairSigner.fromSecret(Array.from(personas[p].secretKey))])) as Record<Persona, any>;
  const now = Date.now();
  const at = (iso: string) => new Date(iso).getTime();
  const MIN = 60_000;

  type Spec = {
    key: string; creator: Persona; category: string; goal: string; target: number; unit: string; question: string;
    deadline: number; resolveBy?: number; evidenceRule: string; source: "manual" | "video" | "webpage"; stake: number;
    marketClass?: 1 | 2; resolutionUrl?: string; resolutionCriteria?: string; entityUrl?: string; challengeCode?: string;
    price: number; rounds: number; size: [number, number];
  };
  const specs: Spec[] = [
    {
      key: "hackathon", creator: "dev", category: "Building", source: "webpage", marketClass: 2, stake: 25,
      goal: "Place top 6 in the Solana Perps and Prediction Markets hackathon with Backr", target: 1, unit: "placement",
      question: "Will Backr place in the top 6 of the Solana Perps and Prediction Markets hackathon (results by Dec 17, 2026)?",
      deadline: at("2026-12-08T21:00:00Z"), resolveBy: at("2026-12-17T23:00:00Z"),
      evidenceRule: "The official winners list on the hackathon page shows Backr in places 1 to 6.",
      resolutionUrl: "https://hackathons.solana.com/hackathons/perps-and-prediction-markets", resolutionCriteria: "Project 'Backr' is listed among the winners in places 1 to 6",
      entityUrl: ENTRY_URL, challengeCode: HACKATHON_CODE, price: 38, rounds: 8, size: [2, 6],
    },
    {
      key: "celeste", creator: "maya", category: "Gaming", source: "video", stake: 15,
      goal: "Beat Celeste Chapter 7 (The Summit) with no assist mode", target: 1, unit: "chapter",
      question: "Will Maya beat Celeste Chapter 7, The Summit, with no assist mode by Dec 13, 2026?",
      deadline: at("2026-12-13T20:00:00Z"), resolveBy: at("2026-12-14T20:00:00Z"),
      evidenceRule: "One continuous video of the final summit screen with the challenge code on paper in frame and assist mode visibly off.",
      challengeCode: code(), price: 64, rounds: 7, size: [1, 4],
    },
    {
      key: "run", creator: "kofi", category: "Fitness", source: "manual", stake: 10,
      goal: "Run 50 km in total before December 20", target: 50, unit: "kilometers",
      question: "Will Kofi run 50 km in total between Dec 8 and Dec 20, 2026?",
      deadline: at("2026-12-20T22:00:00Z"),
      evidenceRule: "A public running log or watch screenshots with dated runs adding up to 50 km.",
      price: 55, rounds: 2, size: [1, 2],
    },
    {
      key: "book", creator: "lena", category: "Learning", source: "manual", stake: 8,
      goal: "Finish reading Designing Data-Intensive Applications", target: 12, unit: "chapters",
      question: "Will Lena finish all 12 chapters of Designing Data-Intensive Applications by Dec 31, 2026?",
      deadline: at("2026-12-31T22:00:00Z"),
      evidenceRule: "Dated notes for each chapter in a public repo or blog.",
      price: 46, rounds: 4, size: [1, 3],
    },
    {
      key: "crate", creator: "sam", category: "Building", source: "manual", stake: 12,
      goal: "Publish version 1.0 of my Rust CLI to crates.io", target: 1, unit: "release",
      question: "Will Sam publish version 1.0 of his Rust CLI tool to crates.io by Dec 8, 2026?",
      deadline: now + 6 * MIN,
      evidenceRule: "The crates.io page shows version 1.0.0 published before the deadline.",
      price: 71, rounds: 4, size: [1, 3],
    },
    {
      key: "pushups", creator: "ines", category: "Fitness", source: "manual", stake: 6,
      goal: "Do 30 push-ups in a row", target: 30, unit: "push-ups",
      question: "Will Ines do 30 push-ups in a row on camera by Dec 8, 2026?",
      deadline: now + 4 * MIN,
      evidenceRule: "An uncut video of 30 consecutive push-ups with full range of motion.",
      price: 58, rounds: 3, size: [1, 2],
    },
  ];
  const traders: Persona[] = ["theo", "ravi", "june", "lena", "kofi", "maya", "dev"];

  // 1. publish
  const ids: Record<string, string> = {};
  for (const m of specs) {
    const market = await api.createCommitment(s[m.creator], {
      goal: m.goal, category: m.category, target: m.target, unit: m.unit, deadline: m.deadline, evidenceRule: m.evidenceRule,
      question: m.question, stake: m.stake * 1e6, evidenceSource: m.source, marketClass: m.marketClass ?? 1,
      resolveBy: m.resolveBy ?? m.deadline, resolutionUrl: m.resolutionUrl ?? null, resolutionCriteria: m.resolutionCriteria ?? null,
      entityUrl: m.entityUrl ?? null, challengeCode: m.challengeCode ?? null,
    });
    ids[m.key] = market.id;
    log(`published ${m.key}: ${market.question}`);
  }

  // 2. trade: each round, matched YES/NO pairs around a drifting price, plus the creator buying some YES
  const price: Record<string, number> = Object.fromEntries(specs.map((m) => [m.key, m.price]));
  const maxRounds = Math.max(...specs.map((m) => m.rounds));
  const rnd = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));
  for (let r = 0; r < maxRounds; r++) {
    for (const m of specs) {
      if (r >= m.rounds) continue;
      const mk = await api.getMarket(ids[m.key]);
      if (mk.status !== "open" && mk.status !== "proposed") continue;
      price[m.key] = Math.min(90, Math.max(10, price[m.key]! + rnd(-4, 4)));
      const p = price[m.key]!;
      const left = (mk.commitment?.noCapacity ?? 0) / 1e6;
      const yesBy = traders.filter((t) => t !== m.creator)[rnd(0, traders.length - 2)]!;
      const noBy = traders.filter((t) => t !== m.creator && t !== yesBy)[rnd(0, traders.length - 3)]!;
      const qty = Math.min(rnd(m.size[0], m.size[1]), Math.floor(left));
      const orders: Array<Promise<unknown>> = [];
      if (qty >= 1) {
        orders.push(api.placeOrder(s[yesBy], { marketId: ids[m.key], side: "YES", limitTick: p + 1, shares: qty }));
        orders.push(api.placeOrder(s[noBy], { marketId: ids[m.key], side: "NO", limitTick: 100 - p + 1, shares: qty }));
      }
      if (r === 0) orders.push(api.placeOrder(s[m.creator], { marketId: ids[m.key], side: "YES", limitTick: p - 2, shares: 2 }));
      const res = await Promise.allSettled(orders);
      res.forEach((x) => x.status === "rejected" && log(`  ${m.key} order: ${(x.reason as Error).message}`));
      log(`round ${r + 1} ${m.key}: ${qty} shares around ${p}¢ (NO left ${left})`);
    }
    if (r === 1) await chatter(s, ids);
    await sleep(62_000);
  }

  // 3. the short markets: proof after the deadline, then review / settle
  await waitStatus(ids.pushups!, "closed");
  await api.submitCommitmentProof(s.ines, ids.pushups!, 30, "Did all 30 in one set this morning, chest to fist on every rep. Sending the uncut video to the reviewer.", null);
  await waitStatus(ids.crate!, "closed");
  await api.submitCommitmentProof(s.sam, ids.crate!, 1, "Version 1.0.0 is published with release notes. Crate page link is in my profile.", null);
  const admin = process.env.ADMIN_TOKEN;
  if (admin) {
    await sleep(15_000);
    const res = await fetch(`${API}/api/admin/commitments/${encodeURIComponent(ids.pushups!)}/review`, {
      method: "POST", headers: { "content-type": "application/json", "x-admin-token": admin },
      body: JSON.stringify({ outcome: "YES", reason: "The uncut video shows 30 consecutive push-ups with full range of motion before the deadline." }),
    });
    log(`push-ups reviewed YES: HTTP ${res.status}`);
  } else log("ADMIN_TOKEN not set: the push-ups market stays in review");
  log("seed done. Market ids:", ids);
}

async function chatter(s: Record<Persona, any>, ids: Record<string, string>) {
  const say = (p: Persona, k: string, t: string) => api.postCommitmentComment(s[p], ids[k]!, t).catch((e: Error) => log(`comment: ${e.message}`));
  await api.submitCommitmentProof(s.kofi, ids.run!, 12.4, "Two runs so far: 7.1 km Monday and 5.3 km this morning.", null).catch((e: Error) => log(`proof: ${e.message}`));
  await api.submitCommitmentProof(s.lena, ids.book!, 5, "Done with part one, chapters 1 to 5. Notes for each chapter are written up.", null).catch((e: Error) => log(`proof: ${e.message}`));
  await say("theo", "celeste", "Chapter 7 B-side is brutal. You have a week though, I'm in on YES.");
  await say("ravi", "celeste", "Grabbed some NO. That last climb ate three of my evenings.");
  await say("june", "hackathon", "Results are due Dec 17. Holding a small YES until then.");
  await say("ravi", "hackathon", "Strong field this time. NO at these prices feels fair.");
  await say("theo", "run", "12 km already? Easy YES if the knee holds up.");
  await say("june", "book", "Chapter 9 is the long one, pace yourself.");
}

async function waitStatus(id: string, status: string) {
  for (let i = 0; i < 60; i++) {
    if ((await api.getMarket(id)).status === status) return;
    await sleep(10_000);
  }
  throw new Error(`${id} never reached ${status}`);
}

const cmd = process.argv[2];
if (cmd === "init") await init();
else if (cmd === "run") await run();
else console.log("usage: tsx scripts/seed-devnet.mts init|run");
