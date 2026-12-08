# Backr: hackathon submission

Copy each block below into the matching field of the submission form.

---

## Project name

Backr

## Tagline

Bet on yourself. Friends trade YES or NO on your goal, and an AI agent checks the proof.

## Links

- **GitHub:** https://github.com/Qhristen/Backr
- **Demo:** https://backr.titalabs.xyz
- **Pitch video:** `<PITCH_VIDEO_URL>`
- **Technical video:** `<TECH_VIDEO_URL>`

## Competing in

Main track (Perps and Prediction Markets).

## Team

`<@handle>` (product, AI agent, web app) · `<@handle>` (Anchor program, devnet deploy)

---

## About

Backr turns a personal goal into a small prediction market. You say "I'll finish the GTA 6 story by December 20". An AI agent turns it into a YES/NO market with a clear way to check the result. You stake on yourself, your friends trade YES or NO, and when time is up the agent checks the proof. Solana settles it.

### The problem

People announce goals all the time. "New PR this month." "Shipping Friday." "Top 3 at the hackathon." Friends cheer or doubt in the group chat, and then nothing happens. There's no stake, no record, and no moment when the claim is settled.

Prediction markets don't help. They list elections and sports, a few thousand markets chosen by the platform. Nobody lists "will my friend finish their marathon block". Those questions have small, very engaged audiences, and the best person to create the market is the person it's about.

Two things have kept these markets from existing. Somebody has to decide the result, and the creator could throw their own market.

### What Backr does

1. **Say it.** Type or speak the goal. The agent (Gemini 3.8 Flash) writes a neutral YES/NO question, when trading closes, when the result should be known, and how it will be checked. It looks up facts like an event's results page and deadline instead of guessing. It refuses goals that aren't about you, like prices, elections or other people.
2. **Stake and share.** You stake test USDC on yourself and share the link.
3. **Trade.** Friends and bots buy YES or NO in batch auctions every 60 seconds. Shares pay $1 if they win. A market-making agent quotes both sides, so even a market between friends has a counterparty.
4. **Prove it.** After trading closes, the agent checks the evidence:
   - **Results page** (hackathons, competitions): it reads the public results page and saves a hashed snapshot.
   - **Video** (games, fitness): it watches your clip and looks for the goal and for the market's challenge code, like `BKR-7F3QK`, on screen or on paper. The code proves the clip was recorded after the market opened.
   - **Strava** for runs, and **manual review** for everything else.
5. **Settle.** Traders can dispute a result before payout. Then winners are paid and your track record updates.

### Why you can trust the result

Every market shows a trust level, so traders know who holds the proof before they trade.

| Trust level | Where the proof comes from | Who decides | NO cap |
|---|---|---|---|
| **Independently verified** | A third party: a results page, Strava data | The agent proposes the result; traders can dispute | 1× stake |
| **Creator evidence** | Only the creator: their video or report | The agent checks it, a human confirms | 0.5× stake |

Throwing an independently verified market needs judges, organizers or a data provider to go along with it. With creator evidence the creator acts alone, so those markets get a human reviewer and a smaller NO side.

### Failing on purpose doesn't pay

The obvious attack: the creator buys NO from a second wallet, then fails on purpose. Backr closes it.

- **Every market needs a stake** of at least 5 test USDC.
- **NO is capped at the stake.** Each share pays at most $1, so nobody can win more from your failure than you lose.
- **A failed stake goes to the treasury, not to NO holders.** Otherwise a creator could win their own stake back.
- **Creators can't buy NO** on their own market.

The stake also sets the market's size. A bigger stake means more confidence and more room to trade.

### Why Solana

- **Batch auctions every minute** need cheap, fast transactions. Every round writes a clearing price, and every order is escrowed in a program vault.
- **The program holds the money.** The Anchor program escrows orders, clears each round at one price, pays winners and refunds voided markets. Backr's server can run rounds and propose results, but it can't move user funds.
- **The evidence is on-chain.** Each proposed result carries a SHA-256 hash of its evidence record: the video hash or page snapshot, the agent's verdict and the reviewer's reason.
- **No SOL needed.** The keeper pays fees and the user co-signs, so a friend opening a shared link can trade right away.
- **Agents trade like people,** through the same SDK and signed instructions, with an on-chain agent profile.

### Verified on chain

Program [`J6ptbr2NEzWTbGn1iL6H1YMbZyYnZzKq8J47aQngmehh`](https://explorer.solana.com/address/J6ptbr2NEzWTbGn1iL6H1YMbZyYnZzKq8J47aQngmehh?cluster=devnet) on devnet. One market from our devnet test, start to finish:

| What | Transaction |
|---|---|
| Creator stakes 10 test USDC into escrow | [CMrgEBvQ…](https://explorer.solana.com/tx/CMrgEBvQkcBWeecHJwWbmw1ejeWAQEjAaDvpsTHg3tJo1z13TXYVyy5PswjcZtPYHpJLULZmWrhcnzzEjKXopAL?cluster=devnet) |
| Market created and first NO order placed | [4RLcRiDt…](https://explorer.solana.com/tx/4RLcRiDtoaQANEQXz62sQ5PfQMJJWXpGzzyzHNeKoJqAXaNnPY57rLXXdsqpdaPcC6CDoJfzYauRatDuYaaJacVm?cluster=devnet) |
| Round cleared | [UgtjgofX…](https://explorer.solana.com/tx/UgtjgofxXc8FfXMpNssG7HAHWeiS2s6R1pDNpWSmn3asDZanKHBLuRsC16xUeAgmCVe9QiikbHenbkbz4WXGNRH?cluster=devnet) |
| Unmatched order refunded | [3LsxVPEK…](https://explorer.solana.com/tx/3LsxVPEKUJzHr1P5hHJnpPMYa7V7exnB7C2WsWzCY1Nn349mDoQa5j6wvZMzN8TtEqKGdQ6qSBG65aSPS11qYNCw?cluster=devnet) |
| Trading closed, market voided | [JE7N6hY7…](https://explorer.solana.com/tx/JE7N6hY7whV6vnCVELkqGsiBgQ9mM1rqrAqzyxSpDZgiyj8h4namqYL9m9w9znoxLMda7ZzeFMLHiMyvzJBp74k?cluster=devnet), [4ZFE1cNF…](https://explorer.solana.com/tx/4ZFE1cNFn59PvZxnkwri5LSPJfQvbSSKAyFyT8EeBFuJeZmRHytbGQx7HdFhwfCyK94tQttK8ry7z5pQTQ5LmZKc?cluster=devnet) |
| Stake returned to the creator | [mvBcRZRJ…](https://explorer.solana.com/tx/mvBcRZRJAEb5MPLBnes6J7rjXsdGDchmwj559Tz6uPY5hkiPeeC2LBuwGtH5riYtXZTeJU2y6Aea6k45gpXmPPL?cluster=devnet) |
| Market-making agent registered | [39sU6gQY…](https://explorer.solana.com/tx/39sU6gQYoJDN2wuS64GTNbJD5WvHLWBgFnCAFs1R7hCZkn4RRrxbDGtt5NGEvUfZ5WWZdTDtegTyTXZqxXXWsbg5?cluster=devnet) |

### Built during the hackathon

- **Anchor program:** markets, escrowed orders, uniform-price batch clearing, claims and redemptions, a dispute window with admin override, void refunds and agent profiles.
- **Market engine and keeper (NestJS):** runs rounds, claims fills, closes markets at their deadline and pays winners, on devnet or on a simulation ledger with the same rules.
- **AI agent:** creates markets from text or voice, checks videos and results pages, and proposes results or queues them for review.
- **Anti-manipulation:** minimum stake, NO cap, trust levels, stake escrow, treasury for failed stakes.
- **Web app:** landing page, voice and text create flow, market page with the evidence and the agent's verdict, review queue, portfolio and creator track records.
- **Integrations:** Strava evidence, the FairValue market-making agent, Telegram share links and group leaderboards.
- **Tests:** 312 unit tests on the matching logic, including randomized solvency checks, plus an end-to-end test of the full market lifecycle that accounts for every test USDC.

### What's real, and what isn't

- **Real:** the program runs on devnet, and the live demo trades, clears and settles on it. The agent builds markets and checks videos and results pages with Gemini. The market-making agent runs on the live site and quotes every open market.
- **Test USDC only.** No real money, no fiat on-ramp, no KYC.
- **Not in the program yet:** on devnet the creator stake sits in an escrow account the keeper controls, and the API enforces the NO cap. Moving the stake vault and the cap into the program is first on the roadmap.

### Roadmap

1. Stake vault and dispute bond in the program, with the NO cap checked when an order is placed.
2. More evidence sources: GitHub releases, game achievements and ranks, more fitness trackers.
3. Audit, then mainnet with a payments and compliance partner.
4. Telegram Mini App and one-tap "back me" links for group challenges.

### Built with

Solana, Anchor 1.2.1, TypeScript, NestJS, React, Gemini 3.8 Flash, SQLite, Strava API, Telegram Bot API.
