/**
 * Test-USDC faucet from the command line.
 *  - solana mode: mints devnet test USDC (keeper = mint authority) to the wallet's token account
 *  - otherwise: calls the API faucet (sim ledger)
 *
 * Usage: pnpm faucet <wallet> [amountUsdc]
 */
import { resolve } from "node:path";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { Connection, PublicKey } from "@solana/web3.js";
import { BackrClient } from "../packages/sdk/dist/index.js";
import { loadKeypair } from "../packages/sdk/dist/node.js";

const [wallet, amountArg] = process.argv.slice(2);
if (!wallet) {
  console.error("usage: pnpm faucet <wallet> [amountUsdc]");
  process.exit(1);
}
const amount = Number(amountArg ?? 100);

async function main() {
  if (process.env.CHAIN_MODE === "solana") {
    const conn = new Connection(process.env.RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
    const keeper = loadKeypair(resolve(import.meta.dirname, "..", process.env.KEEPER_KEYPAIR ?? "keys/keeper.json"));
    const mint = new PublicKey(process.env.USDC_MINT!);
    const ata = await getOrCreateAssociatedTokenAccount(conn, keeper, mint, new PublicKey(wallet!));
    const sig = await mintTo(conn, keeper, mint, ata.address, keeper, Math.round(amount * 1e6));
    console.log(`minted ${amount} test USDC to ${wallet} (${sig})`);
  } else {
    const api = new BackrClient(process.env.API_URL ?? `http://localhost:${process.env.PORT ?? 8787}`);
    const w = await api.faucet(wallet!);
    console.log(`balance ${(w.usdc / 1e6).toFixed(2)} test USDC (sim ledger)`);
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
