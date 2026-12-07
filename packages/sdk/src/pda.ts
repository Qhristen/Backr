/** PDA derivations for programs/backr (seeds documented in programs/backr/src/state.rs). */
import { PublicKey } from "@solana/web3.js";
import { type MarketSpec, encodeParams } from "@backr/shared";

const enc = new TextEncoder();

function u32le(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}
function u64le(n: number | bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
  return b;
}

export function configPda(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("config")], programId)[0];
}

export function marketPda(programId: PublicKey, spec: MarketSpec): PublicKey {
  return PublicKey.findProgramAddressSync(
    [enc.encode("market"), u64le(spec.marketNonce), Uint8Array.of(spec.templateId), encodeParams(spec.params)],
    programId,
  )[0];
}

export function vaultPda(programId: PublicKey, market: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("vault"), market.toBytes()], programId)[0];
}

export function roundPda(programId: PublicKey, market: PublicKey, round: number): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("round"), market.toBytes(), u32le(round)], programId)[0];
}

export function orderPda(programId: PublicKey, market: PublicKey, round: number, user: PublicKey, nonce: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [enc.encode("order"), market.toBytes(), u32le(round), user.toBytes(), Uint8Array.of(nonce)],
    programId,
  )[0];
}

export function positionPda(programId: PublicKey, market: PublicKey, owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("pos"), market.toBytes(), owner.toBytes()], programId)[0];
}

export function agentPda(programId: PublicKey, wallet: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("agent"), wallet.toBytes()], programId)[0];
}
