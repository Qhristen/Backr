# Backr product and architecture

Backr lets a person publish a measurable commitment and invite others to trade on whether it will be completed. The creator sets a target, deadline, and evidence rule. After the deadline, a reviewer checks the evidence and proposes YES, NO, or VOID. Traders can dispute the proposal before settlement.

This build uses devnet test USDC or a local simulation ledger. It has no fiat payment flow.

## Market flow

1. The creator enters a numeric target, unit, deadline, and evidence rule. The question builder suggests wording, and the creator approves the final question.
2. The creator signs the commitment. In simulation mode, the creator can also stake test USDC. Solana mode requires a zero creator stake until the program has a creator stake vault.
3. Wallets place YES and NO limit orders. The Anchor program clears orders in timed batch auctions at one price per round. A market maker can quote both sides through the same SDK.
4. The creator posts progress and evidence. Backr accepts HTTPS links, small image or PDF uploads, and recorded Strava activity for supported fitness commitments.
5. A reviewer checks the evidence at the deadline and proposes a result. The API hashes the evidence snapshot and writes the hash on-chain in Solana mode.
6. A signed dispute pauses simulation settlement until a reviewer decides. On Solana, an administrator can override the proposed result during the program's dispute window.
7. Winning shares redeem for test USDC less the program fee. A VOID result refunds positions.

## Code map

| Area | Location |
|---|---|
| Anchor program | `programs/backr` |
| Shared market types and matching rules | `packages/shared` |
| Signed API and Solana client | `packages/sdk` |
| Commitment, evidence, review, and dispute logic | `services/api/src/commitment.service.ts` |
| Auction keeper and settlement | `services/api/src/engine.service.ts` |
| Web and Telegram Mini App | `apps/web` |
| Market maker | `agents/fair-value` |

The web interface uses the supplied reference for its account summary, filters, market grid, and light layout. Market content describes personal commitments. The same app can open inside Telegram, and group links connect traders to a shared leaderboard.

## Current trust boundaries

The API checks that creators cannot buy NO in their own market and applies wallet exposure limits. A direct caller can bypass those API checks because the generic Anchor market account does not store the commitment creator. The creator stake and dispute bond are held only in the simulation ledger. Proof links and uploads require human review; AI suggestions do not settle markets.

Before a trustless release, add creator identity and its trading restriction to the program, along with creator stake and dispute bond escrow. The build also needs a production moderation process and fiat payment provider before use with real funds.

Build and local run instructions are in [README.md](README.md). The Solana build and deployment steps are in [docs/SOLANA_HANDOFF.md](docs/SOLANA_HANDOFF.md).
