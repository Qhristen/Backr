/** Node-only helpers (agents, scripts): keypair files compatible with the Solana CLI format. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Keypair } from "@solana/web3.js";
import { KeypairSigner } from "./signer.js";

export function loadKeypair(path: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]));
}

/** Load a keypair file, creating it (and its folder) if missing. */
export function loadOrCreateKeypair(path: string): Keypair {
  if (existsSync(path)) return loadKeypair(path);
  const kp = Keypair.generate();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(Array.from(kp.secretKey)));
  return kp;
}

export function signerFromFile(path: string): KeypairSigner {
  return new KeypairSigner(loadOrCreateKeypair(path));
}
