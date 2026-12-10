/**
 * Anchor instruction builders for programs/backr (server side: keeper + transaction preparation).
 *
 * The IDL is produced by `anchor build` in the Solana environment and copied to
 * packages/sdk/src/idl/backr.json (see "Solana program" in README.md). It is passed in at runtime so this
 * package builds before the IDL exists; method/account names follow Anchor camelCase conventions.
 */
import { AnchorProvider, BN, type Idl, Program, type Wallet } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { type Connection, Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { type MarketSpec, encodeParams } from "@backr/shared";
import { agentPda, configPda, marketPda, orderPda, positionPda, roundPda, vaultPda } from "./pda.js";

export const REASON = {
  NONE: 0,
  DEADLINE: 5,
  UNVERIFIABLE: 7,
  NO_RESULT: 8,
  OTHER: 255,
} as const;

export const MARKET_STATUS = { OPEN: 0, CLOSED: 1, RESULT_PROPOSED: 2, FINALIZED: 3, VOIDED: 4 } as const;

/** Read-only wallet for building instructions (the keeper signs separately). */
class NoopWallet implements Wallet {
  constructor(readonly publicKey: PublicKey) {}
  readonly payer = Keypair.generate();
  async signTransaction<T>(tx: T): Promise<T> {
    return tx;
  }
  async signAllTransactions<T>(txs: T[]): Promise<T[]> {
    return txs;
  }
}

export interface OnchainMarket {
  status: number;
  currentRound: number;
  roundEndTs: number;
  closeTs: number;
  roundOrderCount: number;
  lastPrice: number;
  openOrders: number;
  outcome: number;
  yesDemand: number[];
  noDemand: number[];
}

export class BackrProgram {
  readonly program: Program<Idl>;
  readonly programId: PublicKey;
  readonly config: PublicKey;

  constructor(
    idl: Idl,
    connection: Connection,
    readonly keeper: PublicKey,
    readonly usdcMint: PublicKey,
    readonly treasury: PublicKey,
  ) {
    const provider = new AnchorProvider(connection, new NoopWallet(keeper), { commitment: "confirmed" });
    this.program = new Program(idl, provider);
    this.programId = this.program.programId;
    this.config = configPda(this.programId);
  }

  private get m(): any {
    return this.program.methods;
  }

  ata(owner: PublicKey): PublicKey {
    return getAssociatedTokenAddressSync(this.usdcMint, owner, true);
  }

  market(spec: MarketSpec): PublicKey {
    return marketPda(this.programId, spec);
  }

  async fetchMarket(market: PublicKey): Promise<OnchainMarket | null> {
    const a: any = await (this.program.account as any).market.fetchNullable(market);
    if (!a) return null;
    const n = (x: any) => (typeof x === "number" ? x : Number(x.toString()));
    return {
      status: a.status,
      currentRound: a.currentRound,
      roundEndTs: n(a.roundEndTs),
      closeTs: n(a.closeTs),
      roundOrderCount: a.roundOrderCount,
      lastPrice: a.lastPrice,
      openOrders: a.openOrders,
      outcome: a.outcome,
      yesDemand: a.yesDemand.map(n),
      noDemand: a.noDemand.map(n),
    };
  }

  async createMarketIx(spec: MarketSpec, closeTs: number): Promise<TransactionInstruction> {
    const market = this.market(spec);
    return this.m
      .createMarket(new BN(spec.marketNonce), spec.templateId, Array.from(encodeParams(spec.params)), new BN(closeTs))
      .accountsPartial({
        keeper: this.keeper,
        config: this.config,
        market,
        vault: vaultPda(this.programId, market),
        usdcMint: this.usdcMint,
        keeperUsdc: this.ata(this.keeper),
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
  }

  async placeOrderIx(a: {
    market: PublicKey;
    round: number;
    nonce: number;
    side: 1 | 2;
    limitTick: number;
    qty: number;
    user: PublicKey;
    payer: PublicKey;
  }): Promise<TransactionInstruction> {
    return this.m
      .placeOrder(a.round, a.nonce, a.side, a.limitTick, new BN(a.qty))
      .accountsPartial({
        payer: a.payer,
        user: a.user,
        config: this.config,
        market: a.market,
        vault: vaultPda(this.programId, a.market),
        userUsdc: this.ata(a.user),
        order: orderPda(this.programId, a.market, a.round, a.user, a.nonce),
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
  }

  async clearRoundIx(market: PublicKey, round: number): Promise<TransactionInstruction> {
    return this.m
      .clearRound()
      .accountsPartial({ cranker: this.keeper, config: this.config, market, roundResult: roundPda(this.programId, market, round), systemProgram: SystemProgram.programId })
      .instruction();
  }

  async voidRoundIx(market: PublicKey, round: number, reason: number): Promise<TransactionInstruction> {
    return this.m
      .voidRound(reason)
      .accountsPartial({ keeper: this.keeper, config: this.config, market, roundResult: roundPda(this.programId, market, round), systemProgram: SystemProgram.programId })
      .instruction();
  }

  async closeMarketEarlyIx(market: PublicKey, round: number, reason: number): Promise<TransactionInstruction> {
    return this.m
      .closeMarketEarly(reason)
      .accountsPartial({ keeper: this.keeper, config: this.config, market, roundResult: roundPda(this.programId, market, round), systemProgram: SystemProgram.programId })
      .instruction();
  }

  async claimFillIx(a: { market: PublicKey; round: number; user: PublicKey; nonce: number; rentReceiver: PublicKey }): Promise<TransactionInstruction> {
    return this.m
      .claimFill()
      .accountsPartial({
        payer: this.keeper,
        config: this.config,
        market: a.market,
        roundResult: roundPda(this.programId, a.market, a.round),
        order: orderPda(this.programId, a.market, a.round, a.user, a.nonce),
        rentReceiver: a.rentReceiver,
        position: positionPda(this.programId, a.market, a.user),
        vault: vaultPda(this.programId, a.market),
        userUsdc: this.ata(a.user),
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
  }

  async proposeResultIx(market: PublicKey, outcome: 1 | 2, evidenceHash: Uint8Array): Promise<TransactionInstruction> {
    return this.m
      .proposeResult(outcome, Array.from(evidenceHash))
      .accountsPartial({ keeper: this.keeper, config: this.config, market })
      .instruction();
  }

  async overrideResultIx(market: PublicKey, outcome: 1 | 2, evidenceHash: Uint8Array, admin: PublicKey): Promise<TransactionInstruction> {
    return this.m
      .overrideResult(outcome, Array.from(evidenceHash))
      .accountsPartial({ admin, config: this.config, market })
      .instruction();
  }

  async finalizeIx(market: PublicKey): Promise<TransactionInstruction> {
    return this.m.finalize().accountsPartial({ caller: this.keeper, config: this.config, market }).instruction();
  }

  async voidMarketIx(market: PublicKey, reason: number): Promise<TransactionInstruction> {
    return this.m
      .voidMarket(reason)
      .accountsPartial({ authority: this.keeper, config: this.config, market, vault: vaultPda(this.programId, market) })
      .instruction();
  }

  async redeemIx(market: PublicKey, owner: PublicKey): Promise<TransactionInstruction> {
    return this.m
      .redeem()
      .accountsPartial({
        caller: this.keeper,
        config: this.config,
        market,
        position: positionPda(this.programId, market, owner),
        vault: vaultPda(this.programId, market),
        ownerUsdc: this.ata(owner),
        treasury: this.treasury,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction();
  }

  async claimVoidRefundIx(market: PublicKey, owner: PublicKey): Promise<TransactionInstruction> {
    return this.m
      .claimVoidRefund()
      .accountsPartial({
        caller: this.keeper,
        config: this.config,
        market,
        position: positionPda(this.programId, market, owner),
        vault: vaultPda(this.programId, market),
        ownerUsdc: this.ata(owner),
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction();
  }

  async registerAgentIx(agent: PublicKey, payer: PublicKey, name: string, description: string): Promise<TransactionInstruction> {
    return this.m
      .registerAgent(name, description)
      .accountsPartial({ payer, agent, profile: agentPda(this.programId, agent), systemProgram: SystemProgram.programId })
      .instruction();
  }

  async initConfigIx(admin: PublicKey, args: {
    keeper: PublicKey;
    feeBps: number;
    roundDurationSecs: number;
    disputeWindowSecs: number;
    maxQtyPerOrder: number;
    maxOrdersPerWalletPerRound: number;
    dustBuffer: number;
  }): Promise<TransactionInstruction> {
    return this.m
      .initConfig({ ...args, maxQtyPerOrder: new BN(args.maxQtyPerOrder), dustBuffer: new BN(args.dustBuffer) })
      .accountsPartial({ admin, config: this.config, usdcMint: this.usdcMint, treasury: this.treasury, systemProgram: SystemProgram.programId })
      .instruction();
  }
}
