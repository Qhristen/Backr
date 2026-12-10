/**
 * Signer abstraction shared by agents (Keypair), the web burner wallet (Keypair in localStorage) and
 * wallet-adapter wallets (Phantom/Solflare). The server never sees private keys:
 *  - sim mode: the wallet signs a UTF-8 intent message (ed25519)
 *  - solana mode: the wallet co-signs a transaction the keeper already partially signed (fee payer)
 */
import { Keypair, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import nacl from "tweetnacl";

export interface BackrSigner {
  /** base58 public key */
  readonly address: string;
  /** returns a base58 ed25519 signature */
  signMessage(message: string): Promise<string>;
  /** takes and returns a base64-serialized legacy transaction */
  signTransaction(txBase64: string): Promise<string>;
}

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export class KeypairSigner implements BackrSigner {
  constructor(readonly keypair: Keypair) {}

  get address(): string {
    return this.keypair.publicKey.toBase58();
  }

  async signMessage(message: string): Promise<string> {
    const sig = nacl.sign.detached(new TextEncoder().encode(message), this.keypair.secretKey);
    return bs58.encode(sig);
  }

  async signTransaction(txBase64: string): Promise<string> {
    const tx = Transaction.from(b64ToBytes(txBase64));
    tx.partialSign(this.keypair);
    return bytesToB64(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
  }

  static generate(): KeypairSigner {
    return new KeypairSigner(Keypair.generate());
  }

  static fromSecret(secret: Uint8Array | number[]): KeypairSigner {
    return new KeypairSigner(Keypair.fromSecretKey(Uint8Array.from(secret)));
  }

  /** Restore from a base58 private key (as Phantom and Solflare export it) or a JSON byte array. */
  static fromString(input: string): KeypairSigner {
    const t = input.trim();
    let bytes: Uint8Array;
    try {
      bytes = t.startsWith("[") ? Uint8Array.from(JSON.parse(t)) : bs58.decode(t);
    } catch {
      throw new Error("That doesn't look like a Solana private key.");
    }
    if (bytes.length !== 64) throw new Error("That doesn't look like a Solana private key.");
    return new KeypairSigner(Keypair.fromSecretKey(bytes));
  }

  secretKey(): number[] {
    return Array.from(this.keypair.secretKey);
  }

  /** base58 private key, importable in Phantom and Solflare */
  secretBase58(): string {
    return bs58.encode(this.keypair.secretKey);
  }
}

/** Minimal shape of a wallet-adapter wallet (Phantom, Solflare, ...). */
export interface AdapterLike {
  publicKey: { toBase58(): string } | null;
  signMessage?: (message: Uint8Array) => Promise<Uint8Array>;
  signTransaction?: <T extends Transaction>(tx: T) => Promise<T>;
}

export class AdapterSigner implements BackrSigner {
  constructor(private readonly wallet: AdapterLike) {}

  get address(): string {
    if (!this.wallet.publicKey) throw new Error("wallet not connected");
    return this.wallet.publicKey.toBase58();
  }

  async signMessage(message: string): Promise<string> {
    if (!this.wallet.signMessage) throw new Error("this wallet cannot sign messages");
    return bs58.encode(await this.wallet.signMessage(new TextEncoder().encode(message)));
  }

  async signTransaction(txBase64: string): Promise<string> {
    if (!this.wallet.signTransaction) throw new Error("this wallet cannot sign transactions");
    const signed = await this.wallet.signTransaction(Transaction.from(b64ToBytes(txBase64)));
    return bytesToB64(signed.serialize({ requireAllSignatures: false, verifySignatures: false }));
  }
}

/** Verify a base58 ed25519 signature over a UTF-8 message. */
export function verifyMessage(address: string, message: string, signatureB58: string): boolean {
  try {
    return nacl.sign.detached.verify(new TextEncoder().encode(message), bs58.decode(signatureB58), bs58.decode(address));
  } catch {
    return false;
  }
}
