/**
 * Chain gateway. In `sim` mode every method is a no-op (the engine's SQLite ledger is the source of
 * truth). In `solana` mode it sends the keeper transactions to programs/backr on devnet and prepares
 * gasless user transactions (keeper = fee payer, partially signed) for wallets to co-sign.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  ACCOUNT_SIZE,
  TOKEN_PROGRAM_ID,
  createInitializeAccount3Instruction,
  createMintToInstruction,
  createTransferInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { type MarketSpec, parseMarketKey } from "@backr/shared";
import { REASON, BackrProgram } from "@backr/sdk/program";
import { config } from "./config.js";

export { REASON };

export interface PreparedTx {
  txBase64: string;
  /** base64 of the message the user must sign — submit verifies the signed tx matches it */
  messageBase64: string;
}

@Injectable()
export class ChainService implements OnModuleInit {
  private readonly log = new Logger("Chain");
  readonly mode = config.chainMode;
  private conn!: Connection;
  private keeper!: Keypair;
  private admin: Keypair | null = null;
  private prog!: BackrProgram;
  private mint!: PublicKey;
  private treasury!: PublicKey;
  private escrow!: PublicKey;
  private escrowReady: Promise<void> | null = null;
  private static readonly ESCROW_SEED = "backr-stake-v1";

  onModuleInit() {
    if (this.mode !== "solana") {
      this.log.log("CHAIN_MODE=sim — off-chain ledger mirrors the program rules (no transactions sent)");
      return;
    }
    const missing = [
      !config.programId && "PROGRAM_ID",
      !config.usdcMint && "USDC_MINT",
      !existsSync(config.keeperKeypair) && `KEEPER_KEYPAIR (${config.keeperKeypair})`,
      !existsSync(config.idlPath) && `IDL (${config.idlPath})`,
    ].filter(Boolean);
    if (missing.length) throw new Error(`CHAIN_MODE=solana needs: ${missing.join(", ")} — see "Solana program" in README.md`);
    this.conn = new Connection(config.rpcUrl, "confirmed");
    this.keeper = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(config.keeperKeypair, "utf8"))));
    this.admin = existsSync(config.adminKeypair)
      ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(config.adminKeypair, "utf8"))))
      : null;
    this.mint = new PublicKey(config.usdcMint!);
    const idl = JSON.parse(readFileSync(config.idlPath, "utf8"));
    if (idl.address && idl.address !== config.programId) {
      this.log.warn(`IDL address ${idl.address} differs from PROGRAM_ID ${config.programId}; using PROGRAM_ID`);
    }
    idl.address = config.programId;
    const treasury = config.treasury ? new PublicKey(config.treasury) : getAssociatedTokenAddressSync(this.mint, this.keeper.publicKey);
    this.treasury = treasury;
    // Same derivation as PublicKey.createWithSeed: sha256(base || seed || owner program).
    this.escrow = new PublicKey(createHash("sha256").update(Buffer.concat([this.keeper.publicKey.toBuffer(), Buffer.from(ChainService.ESCROW_SEED), TOKEN_PROGRAM_ID.toBuffer()])).digest());
    this.prog = new BackrProgram(idl, this.conn, this.keeper.publicKey, this.mint, treasury);
    this.log.log(`solana mode: program ${config.programId} on ${config.rpcUrl}, keeper ${this.keeper.publicKey.toBase58()}`);
  }

  get enabled() {
    return this.mode === "solana";
  }

  marketAddress(marketId: string): string | null {
    if (!this.enabled) return null;
    return this.prog.market(parseMarketKey(marketId)).toBase58();
  }

  // ------------------------------------------------------------------ user transactions

  private async finishUserTx(ixs: TransactionInstruction[]): Promise<PreparedTx> {
    const tx = new Transaction();
    tx.add(...ixs);
    tx.feePayer = this.keeper.publicKey;
    tx.recentBlockhash = (await this.conn.getLatestBlockhash("confirmed")).blockhash;
    tx.partialSign(this.keeper);
    return {
      txBase64: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"),
      messageBase64: tx.serializeMessage().toString("base64"),
    };
  }

  async prepareOrderTx(a: {
    spec: MarketSpec;
    createCloseTs: number | null;
    round: number;
    nonce: number;
    side: 1 | 2;
    limitTick: number;
    qty: number;
    wallet: string;
  }): Promise<PreparedTx> {
    const user = new PublicKey(a.wallet);
    const market = this.prog.market(a.spec);
    const ixs: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(this.keeper.publicKey, this.prog.ata(user), user, this.mint),
    ];
    if (a.createCloseTs != null) ixs.push(await this.prog.createMarketIx(a.spec, a.createCloseTs));
    ixs.push(
      await this.prog.placeOrderIx({
        market,
        round: a.round,
        nonce: a.nonce,
        side: a.side,
        limitTick: a.limitTick,
        qty: a.qty,
        user,
        payer: this.keeper.publicKey,
      }),
    );
    return this.finishUserTx(ixs);
  }

  async prepareRegisterAgentTx(wallet: string, name: string, description: string): Promise<PreparedTx> {
    return this.finishUserTx([await this.prog.registerAgentIx(new PublicKey(wallet), this.keeper.publicKey, name, description)]);
  }

  /**
   * Creator stake escrow (devnet stand-in until the program holds stakes). The creator co-signs a plain
   * test-USDC transfer into the keeper's token account; the keeper pays the fee.
   */
  get stakeEscrow(): string | null {
    return this.enabled ? this.escrow.toBase58() : null;
  }

  /** The escrow is a token account at a seeded address owned by the keeper, kept apart from the keeper's
   *  own token account (which funds each market's dust buffer). Created once, on first use. */
  private ensureEscrow(): Promise<void> {
    this.escrowReady ??= (async () => {
      if (await this.conn.getAccountInfo(this.escrow)) return;
      const lamports = await this.conn.getMinimumBalanceForRentExemption(ACCOUNT_SIZE);
      await this.sendKeeper([
        SystemProgram.createAccountWithSeed({
          fromPubkey: this.keeper.publicKey, basePubkey: this.keeper.publicKey, seed: ChainService.ESCROW_SEED,
          newAccountPubkey: this.escrow, lamports, space: ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeAccount3Instruction(this.escrow, this.mint, this.keeper.publicKey),
      ], "create stake escrow");
      this.log.log(`stake escrow ${this.escrow.toBase58()} created`);
    })().catch((e) => { this.escrowReady = null; throw e; });
    return this.escrowReady;
  }

  async prepareStakeTx(wallet: string, amount: number): Promise<PreparedTx> {
    await this.ensureEscrow();
    const user = new PublicKey(wallet);
    return this.finishUserTx([createTransferInstruction(this.prog.ata(user), this.escrow, user, amount)]);
  }

  /** Pay a held stake back to the creator (YES or VOID) or to the treasury (NO). */
  async settleStake(creator: string, amount: number, toTreasury: boolean, label: string): Promise<string | null> {
    if (!this.enabled || amount <= 0) return null;
    const escrow = this.escrow;
    const owner = new PublicKey(creator);
    const dest = toTreasury ? this.treasury : this.prog.ata(owner);
    const ixs: TransactionInstruction[] = [];
    if (!toTreasury) ixs.push(createAssociatedTokenAccountIdempotentInstruction(this.keeper.publicKey, dest, owner, this.mint));
    ixs.push(createTransferInstruction(escrow, dest, this.keeper.publicKey, amount));
    return this.sendKeeper(ixs, label);
  }

  /** Verify the co-signed transaction is exactly what we prepared, then send it. */
  async submitSignedTx(signedTxBase64: string, expectedMessageBase64: string): Promise<string> {
    const tx = Transaction.from(Buffer.from(signedTxBase64, "base64"));
    if (tx.serializeMessage().toString("base64") !== expectedMessageBase64) throw new Error("signed transaction does not match the prepared one");
    if (!tx.verifySignatures()) throw new Error("transaction signatures are incomplete or invalid");
    const sig = await this.conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    await this.conn.confirmTransaction(sig, "confirmed");
    return sig;
  }

  // ------------------------------------------------------------------ keeper transactions

  private async sendKeeper(ixs: TransactionInstruction[], label: string): Promise<string | null> {
    if (!this.enabled || ixs.length === 0) return null;
    const tx = new Transaction().add(...ixs);
    tx.feePayer = this.keeper.publicKey;
    tx.recentBlockhash = (await this.conn.getLatestBlockhash("confirmed")).blockhash;
    tx.sign(this.keeper);
    try {
      const sig = await this.conn.sendRawTransaction(tx.serialize());
      await this.conn.confirmTransaction(sig, "confirmed");
      this.log.debug(`${label}: ${sig}`);
      return sig;
    } catch (e) {
      this.log.error(`${label} failed: ${(e as Error).message}`);
      throw e;
    }
  }

  private mkt(marketId: string) {
    return this.prog.market(parseMarketKey(marketId));
  }

  async clearRound(marketId: string, round: number) {
    if (!this.enabled) return null;
    return this.sendKeeper([await this.prog.clearRoundIx(this.mkt(marketId), round)], `clear_round ${marketId}#${round}`);
  }

  async voidRound(marketId: string, round: number, reason: number) {
    if (!this.enabled) return null;
    return this.sendKeeper([await this.prog.voidRoundIx(this.mkt(marketId), round, reason)], `void_round ${marketId}#${round}`);
  }

  async closeEarly(marketId: string, round: number, reason: number) {
    if (!this.enabled) return null;
    return this.sendKeeper([await this.prog.closeMarketEarlyIx(this.mkt(marketId), round, reason)], `close_market_early ${marketId}`);
  }

  /** Crank claim_fill for orders (batched, 3 per transaction). */
  async claimFills(marketId: string, orders: Array<{ round: number; wallet: string; nonce: number }>) {
    if (!this.enabled) return;
    const market = this.mkt(marketId);
    for (let i = 0; i < orders.length; i += 3) {
      const ixs = await Promise.all(
        orders.slice(i, i + 3).map((o) =>
          this.prog.claimFillIx({ market, round: o.round, user: new PublicKey(o.wallet), nonce: o.nonce, rentReceiver: this.keeper.publicKey }),
        ),
      );
      await this.sendKeeper(ixs, `claim_fill ${marketId} x${ixs.length}`);
    }
  }

  async proposeResult(marketId: string, outcome: "YES" | "NO", evidenceHashHex: string) {
    if (!this.enabled) return null;
    return this.sendKeeper(
      [await this.prog.proposeResultIx(this.mkt(marketId), outcome === "YES" ? 1 : 2, Buffer.from(evidenceHashHex, "hex"))],
      `propose_result ${marketId}`,
    );
  }

  async overrideResult(marketId: string, outcome: "YES" | "NO", evidenceHashHex: string) {
    if (!this.enabled) return null;
    if (!this.admin) throw new Error("ADMIN_KEYPAIR is required to correct an on-chain result");
    const ix = await this.prog.overrideResultIx(this.mkt(marketId), outcome === "YES" ? 1 : 2, Buffer.from(evidenceHashHex, "hex"), this.admin.publicKey);
    const tx = new Transaction().add(ix);
    tx.feePayer = this.keeper.publicKey;
    tx.recentBlockhash = (await this.conn.getLatestBlockhash("confirmed")).blockhash;
    tx.sign(this.keeper, this.admin);
    const sig = await this.conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    await this.conn.confirmTransaction(sig, "confirmed");
    return sig;
  }

  async finalize(marketId: string) {
    if (!this.enabled) return null;
    return this.sendKeeper([await this.prog.finalizeIx(this.mkt(marketId))], `finalize ${marketId}`);
  }

  async voidMarket(marketId: string, reason: number) {
    if (!this.enabled) return null;
    return this.sendKeeper([await this.prog.voidMarketIx(this.mkt(marketId), reason)], `void_market ${marketId}`);
  }

  async redeemAll(marketId: string, owners: string[], voided: boolean) {
    if (!this.enabled) return;
    const market = this.mkt(marketId);
    for (let i = 0; i < owners.length; i += 4) {
      const ixs = await Promise.all(
        owners.slice(i, i + 4).map((o) => (voided ? this.prog.claimVoidRefundIx(market, new PublicKey(o)) : this.prog.redeemIx(market, new PublicKey(o)))),
      );
      await this.sendKeeper(ixs, `${voided ? "claim_void_refund" : "redeem"} ${marketId} x${ixs.length}`);
    }
  }

  // ------------------------------------------------------------------ balances / faucet

  async usdcBalance(wallet: string): Promise<number> {
    if (!this.enabled) return 0;
    try {
      const acc = await getAccount(this.conn, this.prog.ata(new PublicKey(wallet)));
      return Number(acc.amount);
    } catch {
      return 0;
    }
  }

  /** Mint test USDC (the keeper is the devnet mint authority — see scripts/faucet.ts). */
  async faucet(wallet: string, amount: number): Promise<string | null> {
    if (!this.enabled) return null;
    const owner = new PublicKey(wallet);
    const ata = this.prog.ata(owner);
    return this.sendKeeper(
      [
        createAssociatedTokenAccountIdempotentInstruction(this.keeper.publicKey, ata, owner, this.mint),
        createMintToInstruction(this.mint, ata, this.keeper.publicKey, amount),
      ],
      `faucet ${wallet}`,
    );
  }

  static sha256Hex(data: string): string {
    return createHash("sha256").update(data).digest("hex");
  }
}
