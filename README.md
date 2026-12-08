# Backr

Backr lets someone publish a measurable personal goal as a YES or NO market. The creator reports progress, other wallets trade with test USDC, and a reviewer checks the evidence after the deadline. The market settles after a dispute window.

Live demo: https://backr.titalabs.xyz. Our own hackathon market uses challenge code BKR-PRDM6; it is here so the agent can tie the hackathon entry to the Backr team.

The app runs on Solana devnet or a local simulation ledger. The Anchor program handles market creation, order escrow, batch clearing, refunds, result proposals, finalization, and redemption. Telegram links and group leaderboards remain available.

## What the current build does

- **Create a commitment.** The creator sets a numeric target, unit, deadline, and evidence rule. Or they describe it in words (typed or spoken) and the Gemini agent drafts the whole market for them to edit. Without a Gemini key the app falls back to a structured question. The creator reviews and signs the market.
- **Stake test USDC.** In simulation mode, the creator stakes 1 to 100 test USDC, capped at 25% of their wallet balance. A YES or VOID result returns the stake. NO holders split the stake after a NO result. Solana mode currently requires a zero creator stake because the program has no creator stake vault.
- **Trade YES or NO.** Wallets sign limit orders. Orders clear in timed, uniform price batch auctions. The FairValue agent quotes both sides of commitment markets. Creators cannot buy NO through the API. New wallets can hold up to 50 shares per market; wallets with a settled prediction can hold up to 200.
- **Track progress.** The creator signs progress reports with a number, note, and optional HTTPS link or a PNG, JPEG, or PDF up to 2 MB. Uploaded files are public to anyone with their proof link. Fitness commitments can also count recorded Strava runs or kilometers when the creator connects Strava. The server refreshes those counts on request and after activity webhook events. Reports remain visible in the evidence log. Any connected wallet can sign a public comment on the market page.
- **Review evidence.** At the deadline, the Gemini agent checks the evidence: it watches proof videos, reads results pages, and proposes the result itself when it is confident. Otherwise it leaves a suggestion for a reviewer. The suggestion has a confidence cap because manual proof and links are not independently verified. A reviewer uses the [review page](apps/web/src/pages/Review.tsx) to propose YES, NO, or VOID with a written reason. The evidence snapshot is hashed with SHA-256.
- **Dispute and settle.** A wallet can sign one dispute during the result window. Simulation mode holds a 5 test USDC bond and pauses finalization until a reviewer decides. An overturned result returns the bond. Solana mode uses the existing on-chain dispute window and admin override instruction. The keeper pays winners automatically after finalization.
- **View accounts.** The feed shows account value, positions, and available test USDC. Portfolio shows orders and an offset action that buys the opposite side in the next auction. Creator profiles show commitment history and completion rates.

The interface follows the supplied market dashboard reference: a centered light shell, account summary, filters, and a three column market grid. The content reflects personal commitments rather than the reference image's generic topics.

## Run locally

Requires Node 22 or newer and pnpm 10.

```bash
pnpm install
pnpm build
ADMIN_TOKEN=local-review-token pnpm --filter @backr/api start
```

Open `http://localhost:8787`. The default mode is `CHAIN_MODE=sim`. Create a test wallet, use the faucet for 100 test USDC, then create a commitment. Run the market maker in another terminal if you want a standing counterparty:

```bash
pnpm --filter @backr/agent-fair-value start
```

When a market reaches its deadline, open `#/review` and enter the `ADMIN_TOKEN` set on the server. The reviewer checks proof and records a result. The default dispute window is 120 seconds. For a local demo, set `DISPUTE_SECS=10` before starting the API.

To use Strava, set `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `STRAVA_REDIRECT_URI`, and `STRAVA_TOKEN_KEY` in `.env`. The redirect URI must match the callback registered with Strava. Set `STRAVA_WEB_RETURN_URL` to the web app's create page. To receive activity updates, create one webhook subscription pointing at `/api/integrations/strava/webhook`, set `STRAVA_WEBHOOK_VERIFY_TOKEN` to the subscription's verify token, and set `STRAVA_SUBSCRIPTION_ID` to the returned ID. The source then appears on the create form. OAuth asks for `activity:read`; tokens are encrypted in SQLite with `STRAVA_TOKEN_KEY`. A reviewer refreshes Strava data again before proposing YES or NO. The activity count excludes manual entries and starts when the market is published. Disconnecting removes the stored connection. See [Strava authentication](https://developers.strava.com/docs/authentication/), [activity listing](https://developers.strava.com/docs/reference/#api-Activities-getLoggedInAthleteActivities), and [webhook setup](https://developers.strava.com/docs/webhooks/).

`pnpm typecheck`, `pnpm test`, and `pnpm --filter @backr/web build` check the TypeScript app. The Anchor 1.2.1 build and deployment steps are in [docs/SOLANA_HANDOFF.md](docs/SOLANA_HANDOFF.md).

## Chain modes

| Feature | `CHAIN_MODE=sim` | `CHAIN_MODE=solana` |
|---|---|---|
| Test USDC balance | SQLite simulation ledger | Devnet SPL token account |
| Orders, clearing, payout | Simulation of program rules | Anchor program transactions |
| Creator stake | Held and settled in the simulation ledger | Zero until a creator stake instruction is added |
| Dispute bond | 5 test USDC in the simulation ledger | Zero; admin correction must fit the on-chain dispute window |
| Proof and review record | API database | API database with the result hash written on-chain |

Solana mode needs a deployed program, its IDL, a test USDC mint, and keeper and admin keypairs. Follow [the handoff](docs/SOLANA_HANDOFF.md) before enabling it.

## API and code map

| Area | Location |
|---|---|
| Anchor program | [programs/backr](programs/backr) |
| Market types and matching rules | [packages/shared](packages/shared) |
| Signed REST client and Solana instructions | [packages/sdk](packages/sdk) |
| Commitment creation, proof, and review | [services/api/src/commitment.service.ts](services/api/src/commitment.service.ts), [services/api/src/api.controller.ts](services/api/src/api.controller.ts) |
| Strava OAuth and activity evidence | [services/api/src/strava.service.ts](services/api/src/strava.service.ts) |
| Batch auction keeper and payout | [services/api/src/engine.service.ts](services/api/src/engine.service.ts) |
| Web app | [apps/web/src](apps/web/src) |
| Market maker | [agents/fair-value](agents/fair-value) |

The REST API exposes `POST /api/commitments/draft`, signed `POST /api/commitments`, signed proof, file upload, and dispute routes under `/api/commitments/:id`, `GET /api/creators/:wallet`, and token protected `POST /api/admin/commitments/:id/review`. Proof attachments are stored under `PROOF_DIR` and should be backed up with the database. Existing market, order, wallet, leaderboard, agent, and Telegram routes remain.

## Current limits

This is a devnet test build. It has manual proof, small image/PDF uploads, HTTPS links, and optional Strava activity counts. Live Strava access still needs app credentials and a webhook subscription. GitHub, bank, and video upload integrations are not implemented. It cannot calculate a defensible feasibility score from manual proof. AI reads submitted text; it does not inspect linked accounts or uploaded files, detect edited images, or settle a result by itself. The reviewer decides the outcome.

The creator NO restriction and per market caps are enforced by the API. The generic Anchor market account does not store a commitment creator, so a direct program caller can bypass those API checks. Creator stakes and dispute bonds are not escrowed by the on-chain program. These need program changes before a trustless release.

The app has no fiat deposits, withdrawals, KYC, or production moderation system. Keep it on devnet and test USDC. [docs/STATUS.md](docs/STATUS.md) lists the remaining verification work.
