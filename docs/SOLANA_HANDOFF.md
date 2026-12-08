# Solana hand-off: build, test and deploy the program

Backr uses this program for binary orders, batch clearing, and payouts. Commitment questions and proof live in the API database, with the result hash written on-chain. Creator stakes, dispute bonds, and the creator NO restriction still need on-chain program changes.

The Anchor program in `programs/backr` builds as sBPFv3 with the toolchain below. The local integration tests and devnet deployment still need verification before switching the service from `CHAIN_MODE=sim` to `CHAIN_MODE=solana`.

## 0. Toolchain

| Tool | Version |
|---|---|
| Rust | stable (1.89+) |
| Solana / Agave CLI | 4.1.2 |
| `cargo-build-sbf` | 4.2.0 or newer |
| Solana platform tools | v1.57 (installed by the SBF build tools if needed) |
| Anchor CLI | **1.2.1** (pinned in `Anchor.toml`; the crate uses `anchor-lang 1.2.1` with `init-if-needed`) |
| Node + pnpm | Node 22+, pnpm 10 (the tests are TypeScript) |

```bash
avm install 1.2.1  # if Anchor CLI 1.2.1 is not installed
sh -c "$(curl -sSfL https://release.anza.xyz/v4.1.2/install)"  # Solana CLI 4.1.2
cargo install cargo-build-sbf --version 4.2.0 --locked  # standalone SBF builder; put ~/.cargo/bin first on PATH
pnpm install        # at the repo root; installs tests/ deps too (tests is a workspace package)
```

## 1. Program ID

The source and both cluster entries in `Anchor.toml` use `J6ptbr2NEzWTbGn1iL6H1YMbZyYnZzKq8J47aQngmehh`, matching `target/deploy/backr-keypair.json`.

```bash
anchor keys sync    # writes the real ID from target/deploy/backr-keypair.json into lib.rs + Anchor.toml
```

Commit the updated `declare_id!` and `Anchor.toml`. Keep `target/deploy/backr-keypair.json` safe and out of git: it controls redeploys at the same address.

## 2. Build and fix compile errors

```bash
anchor build --arch v3 --tools-version v1.57
readelf -h target/deploy/backr.so | grep Flags  # must print 0x3
cargo test -p backr --lib     # pure unit tests in src/matching.rs (incl. brute-force cross-check)
```

Where to look first if the build fails:

- **Stack size and `Box<Account<…>>`.** `Market` holds two `[u64; 99]` demand arrays. The large accounts are already boxed. If you see "Stack offset exceeded", box the remaining `Account`s in that instruction's `Accounts` struct.
- **Instruction args in seeds.** Seeds use instruction arguments via `#[instruction(market_nonce: u64, template_id: u8, params: [u8; 16])]`. The argument order must match the handler signature.
- **IDL build.** Requires the `idl-build` feature (`anchor-lang/idl-build`, `anchor-spl/idl-build`); it is already declared in `programs/backr/Cargo.toml`.
- **Integer overflow.** `overflow-checks = true` is set in the workspace `Cargo.toml`. The maths uses `u128` intermediates and `checked_*`.

If you change anything that affects behaviour, also change the TypeScript mirror in `packages/shared/src/matching.ts` and `simLedger.ts`. Sim mode depends on both sides agreeing.

Devnet rejects new sBPFv0 deployments with `Detected sbpf_version required by the executable which are not enabled`. An artifact with ELF flags `0x0` was built by the old Anchor 1.1.2 / Solana 3.1.10 toolchain; retrying its deployment or reusing its partial upload does not fix it. Rebuild for v3 and confirm flags `0x3` before deploying. If a failed deploy left `target/deploy/backr-upgrade-buffer.json`, preserve that keypair under another name before starting a fresh upload. Keep it until you deliberately close the old buffer and reclaim its rent.

## 3. Test on localnet

```bash
anchor test        # runs tests/backr.ts (ts-mocha) against Surfpool
```

The tests use `round_duration_secs = 5` and `dispute_window_secs = 3` so they finish quickly. They cover:

- lazy create + place + clear, with a uniform price and price improvement refunded
- round void with full refunds
- close early → propose → dispute window → finalize → redeem (2% fee)
- an invalid tick is rejected
- a **randomized solvency test**: random orders, clears, voids and claims, ending with vault balance ≥ all claims and only dust left

If something fails, run the TypeScript reference tests in `packages/shared` and compare the matching logic. The solvency test checks 300 random seeds.

## 4. Deploy to devnet

```bash
solana config set --url devnet
solana airdrop 5                     # repeat or use https://faucet.solana.com if rate-limited
anchor deploy --provider.cluster devnet
```

## 5. Bring the outputs back to this repo

| Output | Destination |
|---|---|
| `target/idl/backr.json` | `packages/sdk/src/idl/backr.json` |
| `target/types/backr.ts` | `packages/sdk/src/idl/backr.ts` (reference only; the SDK takes the IDL as JSON at runtime) |
| Program ID | `.env` → `PROGRAM_ID=` and the updated `lib.rs` / `Anchor.toml` |

Then, on the machine that runs the service:

```bash
pnpm -r --filter ./packages/* build
PROGRAM_ID=<id> pnpm bootstrap:devnet
```

`bootstrap:devnet` does the following:

1. Creates `keys/admin.json`, `keys/keeper.json`, and `keys/fair-value.json` if they are missing.
2. Airdrops SOL to admin and keeper.
3. Creates the **test-USDC mint** (6 decimals). The **keeper is the mint authority**, so the API faucet can mint.
4. Creates the treasury and keeper token accounts and funds the keeper for the per-vault dust buffers.
5. Calls `init_config`.
6. Prints the `.env` lines to add: `CHAIN_MODE=solana`, `PROGRAM_ID`, `USDC_MINT`, `TREASURY`, `KEEPER_KEYPAIR`.

> ⚠️ `init_config` can be called by anyone, once. Run bootstrap **immediately** after deploying, or someone could take the config PDA first. In that case, redeploy to a new program ID. Hardening (require the upgrade authority) is listed in [STATUS.md](STATUS.md).

The keeper pays for every transaction (market creation, order accounts, cranks), so keep it at **≥ 2 SOL** on devnet. The agents need no SOL.

## 6. Run against devnet

```bash
pnpm --filter @backr/api build && pnpm --filter @backr/api start   # with CHAIN_MODE=solana in .env
pnpm smoke                                                           # places orders on-chain via the SDK
```

What to check in the explorer (`?cluster=devnet`):

- the first order on a market creates the market, vault and order in one transaction
- `clear_round` writes a `RoundResult` account each round
- a voided round refunds its orders in full after claims
- after the window, `propose_result` carries the evidence hash, then comes `finalize`, then `redeem`
- the vault ends at about the dust buffer

## 7. Interface the TypeScript side expects

The off-chain code was written against the interface below. If the real IDL differs (names, account order, argument types), fix [packages/sdk/src/program.ts](../packages/sdk/src/program.ts). It is the only file that builds instructions.

| Instruction | Args |
|---|---|
| `init_config` | `ConfigArgs { keeper, fee_bps, round_duration_secs, dispute_window_secs, max_qty_per_order, max_orders_per_wallet_per_round, dust_buffer }` |
| `update_config` | `ConfigArgs` |
| `create_market` | `market_nonce: u64, template_id: u8, params: [u8;16], close_ts: i64` |
| `place_order` | `round: u32, nonce: u8, side: u8, limit_tick: u8, qty: u64` |
| `clear_round`, `claim_fill`, `finalize`, `redeem`, `claim_void_refund` | none |
| `void_round`, `close_market_early`, `void_market` | `reason_code: u8` |
| `propose_result` | `outcome: u8, evidence_hash: [u8;32]` |
| `override_result` | `outcome: u8, evidence_hash: [u8;32]` (admin; restarts the dispute window) |
| `register_agent` | `name: String, description: String` |

| PDA | Seeds |
|---|---|
| config | `"config"` |
| market | `"market", market_nonce (u64 LE), [template_id], params[16]` |
| vault | `"vault", market` |
| round result | `"round", market, round (u32 LE)` |
| order | `"order", market, round (u32 LE), user, [nonce]` |
| position | `"pos", market, owner` |
| agent profile | `"agent", wallet` |
