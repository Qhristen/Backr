/**
 * One-time devnet setup AFTER the program is deployed (see "Solana program" in README.md):
 *  1. creates keypairs in ./keys (admin, keeper, fair-value) if missing
 *  2. airdrops devnet SOL to admin + keeper (falls back to instructions if rate-limited)
 *  3. creates the test-USDC mint (6 decimals, mint authority = keeper, so the API faucet can mint)
 *  4. creates the treasury + keeper token accounts and funds the keeper (dust buffers)
 *  5. calls init_config
 *  6. prints the .env lines to set
 *
 * Usage: PROGRAM_ID=<id> pnpm bootstrap:devnet      (IDL must be at packages/sdk/src/idl/backr.json)
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { Connection, LAMPORTS_PER_SOL, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { BackrProgram } from "../packages/sdk/dist/program.js";
import { loadOrCreateKeypair } from "../packages/sdk/dist/node.js";

const root = resolve(import.meta.dirname, "..");
const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const PROGRAM_ID = process.env.PROGRAM_ID;
const IDL = process.env.IDL_PATH ?? resolve(root, "packages/sdk/src/idl/backr.json");
const ROUND_SECS = Number(process.env.ROUND_SECS ?? 60);
const DISPUTE_SECS = Number(process.env.DISPUTE_SECS ?? 120);

async function ensureSol(conn: Connection, pk: PublicKey, min: number) {
  const bal = await conn.getBalance(pk);
  if (bal >= min * LAMPORTS_PER_SOL) return;
  try {
    const sig = await conn.requestAirdrop(pk, 2 * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, "confirmed");
    console.log(`airdropped 2 SOL → ${pk.toBase58()}`);
  } catch {
    console.warn(`⚠ airdrop failed for ${pk.toBase58()} — fund it at https://faucet.solana.com (need ≥ ${min} SOL), then re-run`);
  }
}

async function main() {
  if (!PROGRAM_ID) throw new Error("set PROGRAM_ID (from `anchor deploy` in the Solana environment)");
  if (!existsSync(IDL)) throw new Error(`IDL not found at ${IDL} — copy target/idl/backr.json from the Solana environment`);
  const conn = new Connection(RPC, "confirmed");
  const admin = loadOrCreateKeypair(resolve(root, "keys/admin.json"));
  const keeper = loadOrCreateKeypair(resolve(root, "keys/keeper.json"));
  const fv = loadOrCreateKeypair(resolve(root, "keys/fair-value.json"));
  console.log("admin ", admin.publicKey.toBase58());
  console.log("keeper", keeper.publicKey.toBase58());
  console.log("market maker", fv.publicKey.toBase58());
  await ensureSol(conn, admin.publicKey, 1);
  await ensureSol(conn, keeper.publicKey, 2);

  let mint = process.env.USDC_MINT ? new PublicKey(process.env.USDC_MINT) : null;
  if (!mint) {
    mint = await createMint(conn, admin, keeper.publicKey, null, 6);
    console.log("created test-USDC mint", mint.toBase58());
  }
  const treasury = await getOrCreateAssociatedTokenAccount(conn, admin, mint, admin.publicKey);
  const keeperAta = await getOrCreateAssociatedTokenAccount(conn, admin, mint, keeper.publicKey);
  if (Number(keeperAta.amount) < 100 * 1e6) {
    await mintTo(conn, admin, mint, keeperAta.address, keeper, 10_000 * 1e6);
    console.log("funded keeper with 10,000 test USDC (dust buffers)");
  }

  const idl = JSON.parse(readFileSync(IDL, "utf8"));
  idl.address = PROGRAM_ID;
  const prog = new BackrProgram(idl, conn, keeper.publicKey, mint, treasury.address);
  if (!(await conn.getAccountInfo(prog.config))) {
    const ix = await prog.initConfigIx(admin.publicKey, {
      keeper: keeper.publicKey,
      feeBps: 200,
      roundDurationSecs: ROUND_SECS,
      disputeWindowSecs: DISPUTE_SECS,
      maxQtyPerOrder: 500 * 1e6,
      maxOrdersPerWalletPerRound: 4,
      dustBuffer: 10_000,
    });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [admin]);
    console.log("init_config", sig);
  } else console.log("config already initialised");

  console.log("\nAdd to .env:\n");
  console.log(`CHAIN_MODE=solana`);
  console.log(`RPC_URL=${RPC}`);
  console.log(`PROGRAM_ID=${PROGRAM_ID}`);
  console.log(`USDC_MINT=${mint.toBase58()}`);
  console.log(`TREASURY=${treasury.address.toBase58()}`);
  console.log(`KEEPER_KEYPAIR=./keys/keeper.json`);
  console.log(`ROUND_SECS=${ROUND_SECS}`);
  console.log(`DISPUTE_SECS=${DISPUTE_SECS}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
