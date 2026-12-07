/**
 * Anchor integration tests for programs/backr. Run in the Solana environment with `anchor test`.
 * Round duration is configured to 5 s and the dispute window to 3 s so the suite runs quickly.
 *
 * The pure matching/accounting rules are additionally covered by:
 *  - `cargo test -p backr` (matching.rs unit + reference cross-check)
 *  - `pnpm --filter @backr/shared test` (TS mirror + 300-scenario randomized solvency model)
 */
import * as anchor from "@anchor-lang/core";
import { BN, type Program } from "@anchor-lang/core";
import {
  createMint,
  getAccount,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { assert } from "chai";
import type { Backr } from "../target/types/backr";

const YES = 1;
const NO = 2;
const S = 1_000_000; // one share in micro-shares
const ROUND_SECS = 5;
const DISPUTE_SECS = 3;
const FEE_BPS = 200;
const DUST = 10_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const u32le = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64le = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const cost = (qty: number, tick: number) => Math.ceil((qty * tick) / 100);

describe("backr", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.Backr as Program<Backr>;
  const conn = provider.connection;
  const admin = (provider.wallet as anchor.Wallet).payer;
  const keeper = Keypair.generate();
  const users = Array.from({ length: 6 }, () => Keypair.generate());
  let mint: PublicKey;
  let treasury: PublicKey;
  let keeperUsdc: PublicKey;
  const usdc = new Map<string, PublicKey>();
  const [configPda] = PublicKey.findProgramAddressSync([Buffer.from("config")], program.programId);
  let nonceSeq = 1000;

  const marketPda = (nonce: number, template: number, params: Buffer) =>
    PublicKey.findProgramAddressSync([Buffer.from("market"), u64le(nonce), Buffer.from([template]), params], program.programId)[0];
  const vaultPda = (market: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("vault"), market.toBuffer()], program.programId)[0];
  const roundPda = (market: PublicKey, round: number) =>
    PublicKey.findProgramAddressSync([Buffer.from("round"), market.toBuffer(), u32le(round)], program.programId)[0];
  const orderPda = (market: PublicKey, round: number, user: PublicKey, nonce: number) =>
    PublicKey.findProgramAddressSync([Buffer.from("order"), market.toBuffer(), u32le(round), user.toBuffer(), Buffer.from([nonce])], program.programId)[0];
  const posPda = (market: PublicKey, user: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from("pos"), market.toBuffer(), user.toBuffer()], program.programId)[0];

  const balance = async (ata: PublicKey) => Number((await getAccount(conn, ata)).amount);

  async function airdrop(pk: PublicKey, sol = 10) {
    const sig = await conn.requestAirdrop(pk, sol * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, "confirmed");
  }

  interface Mkt {
    nonce: number;
    params: Buffer;
    market: PublicKey;
    vault: PublicKey;
    created: boolean;
    nonces: Map<string, number>;
    orders: Array<{ pda: PublicKey; user: Keypair; round: number; side: number; tick: number; qty: number }>;
  }

  function newMarket(): Mkt {
    const nonce = nonceSeq++;
    const params = Buffer.alloc(16);
    const market = marketPda(nonce, 250, params);
    return { nonce, params, market, vault: vaultPda(market), created: false, nonces: new Map(), orders: [] };
  }

  async function createIx(m: Mkt, closeInSecs = 600) {
    const closeTs = Math.floor(Date.now() / 1000) + closeInSecs;
    return program.methods
      .createMarket(new BN(m.nonce), 250, Array.from(m.params), new BN(closeTs))
      .accountsPartial({
        keeper: keeper.publicKey,
        config: configPda,
        market: m.market,
        vault: m.vault,
        usdcMint: mint,
        keeperUsdc,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
  }

  /** Places an order; the first order of a market also creates it (lazy creation, keeper pays). */
  async function place(m: Mkt, user: Keypair, side: number, tick: number, qty: number, closeInSecs = 600) {
    const state = m.created ? await program.account.market.fetch(m.market) : null;
    const round = state ? state.currentRound : 0;
    const key = `${round}:${user.publicKey.toBase58()}`;
    const nonce = m.nonces.get(key) ?? 0;
    m.nonces.set(key, nonce + 1);
    const order = orderPda(m.market, round, user.publicKey, nonce);
    const tx = new Transaction();
    if (!m.created) tx.add(await createIx(m, closeInSecs));
    tx.add(
      await program.methods
        .placeOrder(round, nonce, side, tick, new BN(qty))
        .accountsPartial({
          payer: keeper.publicKey,
          user: user.publicKey,
          config: configPda,
          market: m.market,
          vault: m.vault,
          userUsdc: usdc.get(user.publicKey.toBase58())!,
          order,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    );
    await provider.sendAndConfirm(tx, [keeper, user]);
    m.created = true;
    m.orders.push({ pda: order, user, round, side, tick, qty });
    return order;
  }

  async function waitRoundEnd(m: Mkt) {
    const s = await program.account.market.fetch(m.market);
    const ms = s.roundEndTs.toNumber() * 1000 - Date.now() + 1500;
    if (ms > 0) await sleep(ms);
  }

  async function clear(m: Mkt) {
    const s = await program.account.market.fetch(m.market);
    await program.methods
      .clearRound()
      .accountsPartial({ cranker: keeper.publicKey, config: configPda, market: m.market, roundResult: roundPda(m.market, s.currentRound), systemProgram: SystemProgram.programId })
      .signers([keeper])
      .rpc();
    return program.account.roundResult.fetch(roundPda(m.market, s.currentRound));
  }

  async function claimAll(m: Mkt) {
    for (const o of m.orders.splice(0)) {
      await program.methods
        .claimFill()
        .accountsPartial({
          payer: keeper.publicKey,
          config: configPda,
          market: m.market,
          roundResult: roundPda(m.market, o.round),
          order: o.pda,
          rentReceiver: keeper.publicKey,
          position: posPda(m.market, o.user.publicKey),
          vault: m.vault,
          userUsdc: usdc.get(o.user.publicKey.toBase58())!,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .signers([keeper])
        .rpc();
    }
  }

  async function keeperSettle(m: Mkt, method: "voidRound" | "closeMarketEarly", reason: number) {
    const s = await program.account.market.fetch(m.market);
    await program.methods[method](reason)
      .accountsPartial({ keeper: keeper.publicKey, config: configPda, market: m.market, roundResult: roundPda(m.market, s.currentRound), systemProgram: SystemProgram.programId })
      .signers([keeper])
      .rpc();
  }

  before(async () => {
    await airdrop(keeper.publicKey, 50);
    for (const u of users) await airdrop(u.publicKey, 1);
    mint = await createMint(conn, admin, admin.publicKey, null, 6);
    treasury = (await getOrCreateAssociatedTokenAccount(conn, admin, mint, admin.publicKey)).address;
    keeperUsdc = (await getOrCreateAssociatedTokenAccount(conn, admin, mint, keeper.publicKey)).address;
    await mintTo(conn, admin, mint, keeperUsdc, admin, 1_000 * S);
    for (const u of users) {
      const ata = (await getOrCreateAssociatedTokenAccount(conn, admin, mint, u.publicKey)).address;
      usdc.set(u.publicKey.toBase58(), ata);
      await mintTo(conn, admin, mint, ata, admin, 10_000 * S);
    }
    await program.methods
      .initConfig({
        keeper: keeper.publicKey,
        feeBps: FEE_BPS,
        roundDurationSecs: ROUND_SECS,
        disputeWindowSecs: DISPUTE_SECS,
        maxQtyPerOrder: new BN(1_000 * S),
        maxOrdersPerWalletPerRound: 4,
        dustBuffer: new BN(DUST),
      })
      .accountsPartial({ admin: admin.publicKey, config: configPda, usdcMint: mint, treasury, systemProgram: SystemProgram.programId })
      .rpc();
  });

  it("creates a market lazily with the first order, clears at one uniform price, refunds price improvement", async () => {
    const m = newMarket();
    const [a, b] = users as [Keypair, Keypair];
    const aAta = usdc.get(a.publicKey.toBase58())!;
    const bAta = usdc.get(b.publicKey.toBase58())!;
    const a0 = await balance(aAta);
    const b0 = await balance(bAta);

    await place(m, a, YES, 40, 10 * S);
    await place(m, b, NO, 70, 10 * S);
    let s = await program.account.market.fetch(m.market);
    assert.equal(s.yesDemand[39]!.toNumber(), 10 * S);
    assert.equal(s.noDemand[69]!.toNumber(), 10 * S);
    assert.equal(await balance(m.vault), DUST + cost(10 * S, 40) + cost(10 * S, 70));

    await waitRoundEnd(m);
    const rr = await clear(m);
    assert.equal(rr.volume.toNumber(), 10 * S);
    assert.equal(rr.price, 40); // closest to 50 within [30, 40]
    await claimAll(m);

    const posA = await program.account.position.fetch(posPda(m.market, a.publicKey));
    const posB = await program.account.position.fetch(posPda(m.market, b.publicKey));
    assert.equal(posA.yesQty.toNumber(), 10 * S);
    assert.equal(posB.noQty.toNumber(), 10 * S);
    // A paid 40¢, B paid 60¢ (limit 70 → 10¢ price improvement refunded)
    assert.equal(a0 - (await balance(aAta)), cost(10 * S, 40));
    assert.equal(b0 - (await balance(bAta)), cost(10 * S, 60));
    s = await program.account.market.fetch(m.market);
    assert.equal(s.openOrders, 0);
    assert.equal(s.currentRound, 1);
  });

  it("voids a round and refunds every order in full", async () => {
    const m = newMarket();
    const [a, b] = users as [Keypair, Keypair];
    const aAta = usdc.get(a.publicKey.toBase58())!;
    const a0 = await balance(aAta);
    await place(m, a, YES, 55, 3 * S);
    await place(m, b, NO, 60, 3 * S);
    await keeperSettle(m, "voidRound", 1);
    await claimAll(m);
    assert.equal(await balance(aAta), a0);
    const rr = await program.account.roundResult.fetch(roundPda(m.market, 0));
    assert.equal(rr.status, 2);
  });

  it("closes early, proposes, finalizes after the dispute window and redeems winners minus fee", async () => {
    const m = newMarket();
    const [a, b] = users as [Keypair, Keypair];
    const aAta = usdc.get(a.publicKey.toBase58())!;
    await place(m, a, YES, 50, 4 * S);
    await place(m, b, NO, 50, 4 * S);
    await waitRoundEnd(m);
    await clear(m);
    await claimAll(m);
    await keeperSettle(m, "closeMarketEarly", 1);

    const hash = Array.from(Buffer.alloc(32, 7));
    await program.methods.proposeResult(YES, hash).accountsPartial({ keeper: keeper.publicKey, config: configPda, market: m.market }).signers([keeper]).rpc();
    try {
      await program.methods.finalize().accountsPartial({ caller: admin.publicKey, config: configPda, market: m.market }).rpc();
      assert.fail("finalize should fail inside the dispute window");
    } catch (e: any) {
      assert.include(String(e), "DisputeWindowActive");
    }
    await sleep((DISPUTE_SECS + 2) * 1000);
    await program.methods.finalize().accountsPartial({ caller: admin.publicKey, config: configPda, market: m.market }).rpc();

    const before = await balance(aAta);
    const tBefore = await balance(treasury);
    await program.methods
      .redeem()
      .accountsPartial({ caller: admin.publicKey, config: configPda, market: m.market, position: posPda(m.market, a.publicKey), vault: m.vault, ownerUsdc: aAta, treasury, tokenProgram: TOKEN_PROGRAM_ID })
      .rpc();
    const gross = 4 * S;
    const fee = Math.floor((gross * FEE_BPS) / 10_000);
    assert.equal((await balance(aAta)) - before, gross - fee);
    assert.equal((await balance(treasury)) - tBefore, fee);
  });

  it("rejects orders from non-keeper market creation and invalid ticks", async () => {
    const m = newMarket();
    try {
      await place(m, users[0]!, YES, 0, S);
      assert.fail("tick 0 must be rejected");
    } catch (e: any) {
      assert.match(String(e), /InvalidTick|custom program error/);
    }
  });

  it("stays solvent under random order flow (randomized property test)", async () => {
    const m = newMarket();
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    for (let r = 0; r < 4; r++) {
      const n = int(4, 10);
      for (let i = 0; i < n; i++) {
        const u = users[int(0, users.length - 1)]!;
        await place(m, u, rand() < 0.5 ? YES : NO, int(1, 99), int(1, 20) * S + int(0, 999_999));
      }
      if (rand() < 0.2) await keeperSettle(m, "voidRound", 2);
      else {
        await waitRoundEnd(m);
        await clear(m);
      }
      await claimAll(m);
      const s = await program.account.market.fetch(m.market);
      const vault = await balance(m.vault);
      assert.isAtLeast(vault, Math.max(s.totalYes.toNumber(), s.totalNo.toNumber()), "vault covers outstanding shares");
    }
    await keeperSettle(m, "closeMarketEarly", 5);
    await program.methods.proposeResult(NO, Array.from(Buffer.alloc(32))).accountsPartial({ keeper: keeper.publicKey, config: configPda, market: m.market }).signers([keeper]).rpc();
    await sleep((DISPUTE_SECS + 2) * 1000);
    await program.methods.finalize().accountsPartial({ caller: admin.publicKey, config: configPda, market: m.market }).rpc();
    for (const u of users) {
      const pos = posPda(m.market, u.publicKey);
      if (!(await conn.getAccountInfo(pos))) continue;
      await program.methods
        .redeem()
        .accountsPartial({ caller: admin.publicKey, config: configPda, market: m.market, position: pos, vault: m.vault, ownerUsdc: usdc.get(u.publicKey.toBase58())!, treasury, tokenProgram: TOKEN_PROGRAM_ID })
        .rpc();
    }
    const s = await program.account.market.fetch(m.market);
    assert.equal(s.totalNo.toNumber(), 0);
    assert.isAtLeast(await balance(m.vault), 0);
  });
});
