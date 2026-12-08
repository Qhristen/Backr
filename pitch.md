# Backr: back yourself

**Say what you'll do. Friends bet on whether you will. An AI agent checks the proof, and Solana settles it.**

Backr turns personal commitments into small prediction markets. A creator says "I'll beat World 3 of Celeste by Friday" or "I'm going to place top 6 in the Solana perps hackathon". An agent turns that sentence into a clear YES/NO market. The creator stakes on themselves, and anyone can trade YES or NO in on-chain batch auctions until the deadline. Afterwards the agent checks the evidence, a video or a public results page, and proposes the result. Traders can dispute it before payout.

> Links: [GitHub](https://github.com/Qhristen/Backr) · Live demo: `<LIVE_URL>` · Demo video: `<VIDEO_URL>` · Devnet program: [`J6ptbr2NEzWTbGn1iL6H1YMbZyYnZzKq8J47aQngmehh`](https://explorer.solana.com/address/J6ptbr2NEzWTbGn1iL6H1YMbZyYnZzKq8J47aQngmehh?cluster=devnet)

---

## The problem

- **People make public commitments all the time and nothing backs them.** "New PR this month." "Shipping on Friday." "Top 3 at the hackathon." Friends cheer or doubt in group chats, but there's no stake, no record, and no clear moment the claim is settled.
- **Commitment apps work on one person and their own money.** Apps like stickK and Beeminder have proven that money on the line changes behavior. But it's you against a fee schedule: nobody else takes the other side, there's no price, and no social signal.
- **Prediction markets ignore the long tail.** Polymarket and Kalshi list elections and sports, a few thousand markets curated by the platform. Nobody lists "will my friend finish their marathon training". Those questions have small, highly engaged audiences, and the person best placed to create the market is its subject.
- **Who decides the result is the hard part.** Self-reported outcomes are easy to fake, and paying humans to review every small market doesn't scale.

## The product

1. **Say it.** Type or speak a challenge. The Gemini 3.8 Flash agent turns it into a market: a neutral YES/NO question, the date trading closes, the date the result should be known, how it will be checked, a challenge code, and a suggested stake. The creator edits any field, or asks for changes in words ("make it top 3"). Challenges that aren't about the creator (prices, elections, other people), or that no one could verify, are refused at this step.
2. **Stake and share.** The creator stakes test USDC on themselves and shares the market.
3. **Trade.** Friends and bots trade YES/NO in uniform-price batch auctions, priced in 1¢ ticks with $1 payout shares. A market-making agent (FairValue) quotes both sides, so thin markets still have a counterparty.
4. **Prove it.** After trading closes, the agent checks the evidence. For independently verified markets it proposes the result itself when confident. For creator-evidence markets its verdict goes to a human review queue, and a reviewer confirms it.
   - **AI video check** (games, fitness, performances): Gemini watches the uploaded clip. It looks for the achievement and for the market's challenge code shown on screen, on paper or in game chat. The code proves the clip was recorded after the market existed, so old footage can't be reused.
   - **AI results-page check** (hackathons, competitions, admissions): the agent reads the public results page against the market's criteria. The server also takes its own snapshot of the page and hashes it. Before publishing, the creator puts the challenge code on their entry page (submission or README), which ties the entry to them.
   - **Strava** for runs, and **manual review** for everything else.
5. **Dispute and settle.** Any trader can dispute a proposed result during the dispute window. Then the market finalizes, winners are paid automatically, and the creator's track record updates.

## Why creators can't profit from failing

This is the obvious attack on "bet on yourself" markets: a creator buys NO from a second wallet, then fails on purpose. Backr closes it at the market level:

- **Every market needs a creator stake** (minimum 5 test USDC).
- **NO shares outstanding are capped at the stake.** For creator-evidence markets (see below) the cap is half the stake.
- **A forfeited stake goes to the treasury, not to NO holders.** Paying it to NO holders would let a creator win their own stake back through a second wallet.
- **Result:** throwing a market can never pay more than the stake it costs. The stake also sets the market's size, so a bigger stake signals more confidence.

For class-2 markets (a public third party decides), trading closes before the judging starts, so insiders can't trade on the result.

### Trust levels: who holds the proof

The cap stops a thrown market from paying. It can't make a deliberate failure look different from a real one. That depends on who produces the evidence, so every market shows a trust level:

| Trust level | Evidence | Examples | Who resolves | NO cap |
|---|---|---|---|---|
| **Independently verified** | A third party records the result | Hackathon results page, Strava activity data | The agent proposes the result itself; traders can dispute | 1× stake |
| **Creator evidence** | Only the creator can produce it | A proof video, a manual report | The agent checks it, then a human reviewer confirms | 0.5× stake |

Throwing an independently verified market needs other people to go along with it: judges, an organizer, a data provider. With creator evidence, the creator acts alone, so those markets get a human in the loop and a smaller NO side. Traders see the label on every market card before they trade.

## Why Solana

- **Batch auctions need a cheap, fast chain.** Every round writes a clearing result and every order is escrowed in a program vault. That's only affordable with Solana's fees and confirmation times, and it's what makes many small markets viable.
- **Escrow and payouts are enforced by the program, not by Backr.** The Anchor program holds the USDC, clears rounds at a single uniform price, pays winners and handles void refunds. Backr's server can crank and propose, but it can't take funds.
- **The evidence is on-chain.** When a result is proposed, a SHA-256 hash of the evidence record goes on-chain with it. That record holds the video's hash or the page snapshot, the agent's verdict and the reviewer's reason. Anyone can check a settled market against its proof.
- **Gasless for users.** The keeper pays transaction fees and the user co-signs, so someone opening a friend's shared link doesn't need SOL to trade.
- **Agents are first-class traders.** Bots trade through the same SDK and the same signed instructions as people, and they're labeled on-chain with an agent profile.

## Business model

- **Fees:** a 2% fee on winning redemptions.
- **Forfeited stakes:** a creator's stake goes to the treasury when they fail their own market.
- **Later:** premium verification (more evidence sources, faster review) and branded challenges for communities, gyms, game studios and hackathons.

## What we built during the hackathon

- **Anchor program:** markets, escrowed orders, uniform-price batch clearing, claim and redeem, a dispute window with admin override, void refunds, and agent profiles. Batch-auction matching is mirrored in TypeScript and checked by 312 tests, including randomized solvency tests.
- **Market engine and keeper (NestJS):** runs rounds, auto-claims fills, closes markets at their deadlines and pays winners. It runs on a simulation ledger with the same rules as the program, or against devnet.
- **AI agent (Gemini 3.8 Flash):**
  - turns typed or spoken text into a market, and refuses challenges that aren't about the creator or can't be verified
  - checks proof videos natively, with the challenge code required
  - checks results pages, with a hashed page snapshot
  - runs a resolver loop that proposes results on its own when confident, and otherwise queues the market for review
- **Anti-manipulation rules:** minimum stake, NO capped at the stake, forfeited stakes and fees to the treasury, and trust levels (the agent settles only independently verified markets on its own).
- **Web app:** a landing page, a voice and text create flow with an editable market card, the market page with an evidence and verdict card and video playback, a review queue, a portfolio, and creator track records.
- **Integrations:** Strava activity evidence, the FairValue market-making agent, and Telegram links and group leaderboards.
- **Tests:** a full end-to-end lifecycle test (44 checks):
  - create, trade and clear
  - proof and review
  - dispute and finalize
  - payout and void refunds
  - every USDC accounted for across wallets, treasury and vaults

  A separate video test covers upload, rejecting a fake video, and the resolver handling the clip.

## Status (honest)

- **Running:** the full lifecycle runs end to end on the simulation ledger, which enforces the same rules as the program.
- **Devnet:** the program is deployed and configured at `J6ptbr2NEzWTbGn1iL6H1YMbZyYnZzKq8J47aQngmehh` (sBPFv3 build, Anchor 1.2.1), and markets have been created and cleared on-chain. `<UPDATE once the app runs end to end in CHAIN_MODE=solana>`
- **Test USDC only:** no real money, no fiat on-ramp, no KYC.
- **Not on-chain yet:** in Solana mode, the creator stake and dispute bond are still held by the backend, and the NO cap is enforced by the API rather than the program. Moving them into the program is the first roadmap item.

## Roadmap

1. **Program-held stakes:** a creator stake vault and dispute bond in the program, with the NO cap checked in `place_order`.
2. **More evidence sources:** GitHub (commits, releases), game platform APIs (achievements, ranks) and more fitness trackers.
3. **Audit, then mainnet** with a compliance and payments partner for real-money markets.
4. **Social distribution:** Telegram Mini App, one-tap "Back me" share links, and group challenges.

## Why now

AI can now watch a video or read a results page and say what happened, with a confidence score, in seconds and for cents. That makes verification cheap enough for markets about one person's goal. Solana makes trading and settling those markets cheap. Backr puts the two together.
