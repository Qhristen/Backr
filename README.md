# Backr

Backr turns a personal goal into a YES or NO prediction market on Solana. The creator describes the goal and stakes test USDC on themselves. Other wallets trade YES or NO in batch auctions. After the deadline, an AI agent checks the evidence, and the market settles on-chain after a dispute window.

Live demo (Solana devnet): https://backr.titalabs.xyz. Our own hackathon market uses challenge code BKR-PRDM6, which lets the agent tie the hackathon entry to the Backr team.

The app runs on Solana devnet or on a local simulation ledger. The Anchor program handles market creation, order escrow, batch clearing, refunds, result proposals, finalization and redemption. Telegram links and group leaderboards are also available.

## What the current build does

- **Create a market.** The creator describes the goal in words, typed or spoken. The Gemini agent drafts the market: question, category, deadline, verification source, resolution criteria and a challenge code. It refuses goals that are not about the creator, cannot be checked, or are harmful. The creator can edit any field, or ask for changes in words, then signs and publishes. A structured form is available as a fallback, and is used when no Gemini key is set.
- **Stake on yourself.** Every market needs a creator stake of at least 5 test USDC and at most 100, capped at 25% of the creator's balance. A YES or VOID result returns the stake. On a NO result the stake goes to the treasury, so a creator gains nothing by failing on purpose. On devnet the creator signs a token transfer into a keeper-held escrow account, which returns or forfeits the stake when the market settles.
- **Trust levels.** Markets checked against a results web page or Strava are marked *Independently verified*. Markets that rely on the creator's own video or uploaded proof are marked *Creator evidence*. Outstanding NO shares are capped at the creator's stake, or half of it for creator evidence.
- **Trade YES or NO.** Wallets sign limit orders, and orders clear in 60-second uniform-price batch auctions. The FairValue agent quotes both sides. Creators cannot buy NO on their own market. New wallets can hold up to 50 shares per market; wallets with a settled prediction can hold up to 200.
- **Track progress.** The creator posts signed progress reports with an optional HTTPS link, image, PDF or video. Fitness markets can count Strava runs or kilometers. Any connected wallet can sign a comment on the market page.
- **Resolve.** After the deadline, the agent reads results pages and watches proof videos, looking for the challenge code so old footage cannot be reused. For independently verified markets it proposes the result itself when confident. Creator-evidence markets always go to a reviewer on the [review page](apps/web/src/pages/Review.tsx), who proposes YES, NO or VOID with a reason. The evidence snapshot is hashed with SHA-256, and the hash is written on-chain with the result.
- **Dispute and settle.** A wallet can sign one dispute during the result window, and a reviewer decides it. The keeper pays winners automatically after finalization.
- **Accounts.** Portfolio shows positions and orders, with an offset action that buys the opposite side in the next auction. Creator profiles show market history and completion rates.

## Run locally

Requires Node 22 or newer and pnpm 10.

```bash
pnpm install
pnpm build
ADMIN_TOKEN=local-review-token pnpm --filter @backr/api start
```

Open `http://127.0.0.1:8787`, or set `PORT` if that port is taken (Windows sometimes reserves 8787). The default mode is `CHAIN_MODE=sim`. Create a test wallet, use the faucet for 100 test USDC, then create a market. To have a counterparty, run the market maker in another terminal:

```bash
pnpm --filter @backr/agent-fair-value start
```

Set `GEMINI_API_KEY` to enable the agent: market drafting, results-page checks and video checks. Without it, the create form and manual review still work.

When a market reaches its deadline, open `#/review` and enter the `ADMIN_TOKEN` set on the server. The default dispute window is 120 seconds; for a local demo, set `DISPUTE_SECS=10`.

To use Strava, set the following in `.env`:

- `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET` and `STRAVA_TOKEN_KEY`
- `STRAVA_REDIRECT_URI`, which must match the callback registered with Strava
- `STRAVA_WEB_RETURN_URL`, the web app's create page

For activity updates, create one webhook subscription pointing at `/api/integrations/strava/webhook`, then set `STRAVA_WEBHOOK_VERIFY_TOKEN` and `STRAVA_SUBSCRIPTION_ID`. Backr encrypts the tokens in SQLite and never counts manually entered activities.

`pnpm typecheck`, `pnpm test` and `pnpm --filter @backr/web build` check the TypeScript code.

## Chain modes

| Feature | `CHAIN_MODE=sim` | `CHAIN_MODE=solana` |
|---|---|---|
| Test USDC balance | SQLite simulation ledger | Devnet SPL token account |
| Orders, clearing, payout | Simulation of the program rules | Anchor program transactions |
| Creator stake | Simulation ledger | Keeper-held escrow token account |
| Dispute bond | 5 test USDC in the simulation ledger | None; admin override within the on-chain dispute window |
| Proof and review record | API database | API database, with the result hash on-chain |

The devnet deployment is program `J6ptbr2NEzWTbGn1iL6H1YMbZyYnZzKq8J47aQngmehh`.

## Solana program

The program in [programs/backr](programs/backr) builds with Anchor 1.2.1, Solana CLI 4.1.2 and `cargo-build-sbf` 4.2.0 as sBPFv3. Devnet rejects older sBPFv0 builds.

```bash
anchor build --arch v3 --tools-version v1.57
cargo test -p backr --lib          # matching unit tests
anchor test                        # localnet integration and solvency tests
anchor deploy --provider.cluster devnet
```

Then:

1. Copy `target/idl/backr.json` to `packages/sdk/src/idl/backr.json`.
2. Run `PROGRAM_ID=<id> pnpm bootstrap:devnet` **immediately**, because anyone can call `init_config` once. The bootstrap creates the admin, keeper and agent keypairs in `keys/`, a test USDC mint with the keeper as mint authority, and the treasury. It then prints the `.env` lines for `CHAIN_MODE=solana`.
3. Keep the keeper funded with at least 2 SOL, since it pays every transaction fee.
4. [packages/sdk/src/program.ts](packages/sdk/src/program.ts) is the only file that builds program instructions.
5. If you change the matching rules, update `packages/shared/src/matching.ts` and `simLedger.ts` too, so sim mode keeps agreeing with the program.

## Code map

| Area | Location |
|---|---|
| Anchor program | [programs/backr](programs/backr) |
| Market types and matching rules | [packages/shared](packages/shared) |
| Signed REST client and Solana instructions | [packages/sdk](packages/sdk) |
| Market creation, stake, proof and review | [services/api/src/commitment.service.ts](services/api/src/commitment.service.ts) |
| AI drafting and evidence checks | [services/api/src/ai.service.ts](services/api/src/ai.service.ts), [services/api/src/resolver.service.ts](services/api/src/resolver.service.ts) |
| Stake escrow and chain calls | [services/api/src/chain.service.ts](services/api/src/chain.service.ts) |
| Batch auction keeper and payout | [services/api/src/engine.service.ts](services/api/src/engine.service.ts) |
| Strava OAuth and activity evidence | [services/api/src/strava.service.ts](services/api/src/strava.service.ts) |
| Web app | [apps/web/src](apps/web/src) |
| Market maker | [agents/fair-value](agents/fair-value) |
| Devnet bootstrap and demo seed | [scripts](scripts) |

## Current limits

This is a devnet build using test USDC. It has no fiat deposits, withdrawals, KYC or production moderation.

- **Stake custody.** The devnet stake escrow is held by the keeper. It is visible on-chain but custodial.
- **API-only checks.** The program does not yet store the market creator, so the NO cap and the creator-NO rule are enforced by the API only. A direct program caller can bypass them.
- **Next steps before mainnet:**
  - a program-held stake vault, with the cap checked in `place_order`
  - on-chain dispute bonds
  - an `init_config` restricted to the upgrade authority
  - an audit
