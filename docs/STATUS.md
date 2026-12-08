# Backr status

Backr is a personal commitment market app for test USDC. The repository includes the web app, API, Anchor program, shared matching rules, signed SDK, and a market maker. The default chain mode uses a local simulation ledger. Solana mode targets devnet.

## Implemented

- Commitment creation with a numeric target, unit, deadline, evidence rule, and signed market publication.
- YES and NO limit orders with timed uniform price batch auctions, claims, refunds, positions, and settlement.
- A market maker that quotes both sides of commitment markets through the SDK.
- Signed progress reports, HTTPS evidence links, small proof uploads, and optional Strava activity counts.
- Reviewer proposals with an evidence hash, signed disputes, and payout after the dispute window.
- Account summary, commitment grid, market detail, portfolio, creator profiles, review page, Telegram links, and group leaderboard.
- Anchor 1.2.1 configuration and program source in `programs/backr`.

## Remaining verification

- Run the Anchor integration tests and deploy the verified sBPFv3 program to devnet at `J6ptbr2NEzWTbGn1iL6H1YMbZyYnZzKq8J47aQngmehh`. The generated IDL is in `packages/sdk/src/idl/backr.json`. Follow [SOLANA_HANDOFF.md](SOLANA_HANDOFF.md).
- Send a devnet transaction through `CHAIN_MODE=solana` and check account lists, instruction arguments, and first order transaction size against the generated IDL.
- Click through commitment creation, proof upload, review, dispute, and settlement in a browser and Telegram Mini App.
- Configure a Strava application and webhook to verify OAuth and activity updates against live Strava data.

## Local checks

The TypeScript packages and web bundle build. The shared matching tests and Strava tests pass. A simulation smoke run created a commitment, placed opposing orders, cleared a round at 50¢, and credited both positions. The host Rust program passes `cargo check`, all seven Rust unit tests pass, and the sBPF build has ELF flags `0x3`.

## Product limits

Creator stake and dispute bond escrow exist in simulation mode only. The API enforces creator trading restrictions and exposure limits, but the generic Anchor market account does not. Proof review remains a human decision. The app has no fiat deposits or withdrawals. Use devnet and test USDC.
