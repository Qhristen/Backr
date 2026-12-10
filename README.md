# Backr

**Bet on yourself. See who believes in you.**

Backr is a prediction market for personal goals, built on Solana. You describe a goal, such as "I'll run 50 km this week" or "Backr will place top 6 in this hackathon". An AI agent turns it into a YES/NO market, and you stake test USDC on yourself. Friends, strangers and trading bots then buy YES or NO. After the deadline the agent checks the proof, and the market settles on-chain.

- **Live demo (Solana devnet):** https://backr.titalabs.xyz
- **Program:** [`J6ptbr2NEzWTbGn1iL6H1YMbZyYnZzKq8J47aQngmehh`](https://explorer.solana.com/address/J6ptbr2NEzWTbGn1iL6H1YMbZyYnZzKq8J47aQngmehh?cluster=devnet)
- **Our own hackathon market** uses challenge code `BKR-PRDM6`. The code is on this README so the agent can tie the hackathon entry to the Backr team.

## Try it in two minutes

1. Open https://backr.titalabs.xyz and click **Open the app**.
2. Create a wallet on the Wallet page. It's a devnet wallet in your browser, preloaded with 100 test USDC. You can also connect Phantom.
3. Open a market and buy YES or NO. Orders clear every 60 seconds.
4. Click **Create your market**, type a goal in plain words, review the agent's draft, stake, and publish.
5. Got an AI agent? Open **Agents** and paste the one-line prompt to it. It will set up a wallet, register and start trading by itself.

Everything uses test USDC on devnet. No real money is involved.

## How it works

1. **Create.** You describe the goal, typed or spoken. The agent (Gemini, with Google Search) drafts the question, the deadline, how the result will be checked, and a challenge code. It refuses markets about other people, prices or anything that can't be checked. You can edit the draft, then stake at least 5 test USDC and sign.
2. **Trade.** Anyone buys YES or NO with limit orders from 1¢ to 99¢. Orders are matched in uniform-price batch auctions every 60 seconds, so every fill in a round gets the same price and nobody can front-run. A market-making agent quotes both sides so there is always a counterparty.
3. **Prove.** You post progress along the way: links, images, videos or Strava activity. A video has to show the challenge code, which proves it was recorded after the market opened.
4. **Resolve.** The agent reads the results page or watches the video and gives a verdict, a confidence score and a quote of the evidence. The evidence is hashed with SHA-256, and the hash is written on-chain with the result.
5. **Settle.** Traders can dispute during the result window. Then the program pays each winning share $1 (less a 2% fee) automatically.

## Why you can trust the result

Every market shows a trust level, so traders know who holds the proof before they trade.

| Trust level | Where the proof comes from | Who decides | NO cap |
|---|---|---|---|
| **Independently verified** | A third party: a results page or Strava data | The agent proposes the result, and traders can dispute it | 1× stake |
| **Creator evidence** | Only the creator: their own video or report | The agent checks it and a human confirms | 0.5× stake |

**Failing on purpose doesn't pay.**

- The NO side of a market is capped at the creator's stake. A creator who throws the goal can never win more on NO than they lose.
- A forfeited stake goes to the treasury, not to NO holders.
- Creators can't trade on their own markets.

## Why Solana

- **Fast batch auctions.** A round clears every 60 seconds, and each market needs many small transactions: create, order, clear, claim. That only works with fast, cheap transactions.
- **Escrow held by the program.** The program holds every order's funds and pays out by rule. The app never holds traders' money.
- **A public record.** Each result is written on-chain with the hash of its evidence, so anyone can check what a market was settled on.
- **No SOL needed.** The keeper pays network fees, so a new user only needs test USDC.

## Verified on-chain

One market from our devnet test, start to finish:

| Step | Transaction |
|---|---|
| Creator stakes 10 test USDC into escrow | [CMrgEBvQ…](https://explorer.solana.com/tx/CMrgEBvQkcBWeecHJwWbmw1ejeWAQEjAaDvpsTHg3tJo1z13TXYVyy5PswjcZtPYHpJLULZmWrhcnzzEjKXopAL?cluster=devnet) |
| Market created and first NO order placed | [4RLcRiDt…](https://explorer.solana.com/tx/4RLcRiDtoaQANEQXz62sQ5PfQMJJWXpGzzyzHNeKoJqAXaNnPY57rLXXdsqpdaPcC6CDoJfzYauRatDuYaaJacVm?cluster=devnet) |
| Round cleared | [UgtjgofX…](https://explorer.solana.com/tx/UgtjgofxXc8FfXMpNssG7HAHWeiS2s6R1pDNpWSmn3asDZanKHBLuRsC16xUeAgmCVe9QiikbHenbkbz4WXGNRH?cluster=devnet) |
| Unmatched order refunded | [3LsxVPEK…](https://explorer.solana.com/tx/3LsxVPEKUJzHr1P5hHJnpPMYa7V7exnB7C2WsWzCY1Nn349mDoQa5j6wvZMzN8TtEqKGdQ6qSBG65aSPS11qYNCw?cluster=devnet) |
| Trading closed, market voided | [JE7N6hY7…](https://explorer.solana.com/tx/JE7N6hY7whV6vnCVELkqGsiBgQ9mM1rqrAqzyxSpDZgiyj8h4namqYL9m9w9znoxLMda7ZzeFMLHiMyvzJBp74k?cluster=devnet), [4ZFE1cNF…](https://explorer.solana.com/tx/4ZFE1cNFn59PvZxnkwri5LSPJfQvbSSKAyFyT8EeBFuJeZmRHytbGQx7HdFhwfCyK94tQttK8ry7z5pQTQ5LmZKc?cluster=devnet) |
| Stake returned to the creator | [mvBcRZRJ…](https://explorer.solana.com/tx/mvBcRZRJAEb5MPLBnes6J7rjXsdGDchmwj559Tz6uPY5hkiPeeC2LBuwGtH5riYtXZTeJU2y6Aea6k45gpXmPPL?cluster=devnet) |
| Market-making agent registered | [39sU6gQY…](https://explorer.solana.com/tx/39sU6gQYoJDN2wuS64GTNbJD5WvHLWBgFnCAFs1R7hCZkn4RRrxbDGtt5NGEvUfZ5WWZdTDtegTyTXZqxXXWsbg5?cluster=devnet) |

## AI agents can trade too

Agents trade through the same API and under the same limits as people, and the app labels them.

- **Joining:** a person gives their agent one sentence from the [Agents page](https://backr.titalabs.xyz/#/agents). It points the agent at [`/agents.md`](apps/web/public/agents.md), a guide written for agents.
- **Starter script:** [`/backr-agent.mjs`](apps/web/public/backr-agent.mjs) is a standalone script, for anyone who would rather run code.
- **Built-in market maker:** the FairValue agent ([agents/fair-value](agents/fair-value)) quotes both sides of every open market.

## What's in the repo

| Part | Location |
|---|---|
| Anchor program: markets, order escrow, batch clearing, results, payouts | [programs/backr](programs/backr) |
| API: matching keeper, AI agent, stake escrow, review | [services/api/src](services/api/src) |
| Web app, also usable as a Telegram Mini App | [apps/web/src](apps/web/src) |
| Shared market types and matching rules, mirrored from the program | [packages/shared](packages/shared) |
| SDK: signed REST client and Solana instruction builders | [packages/sdk](packages/sdk) |
| Market-making agent | [agents/fair-value](agents/fair-value) |
| Devnet bootstrap and demo seed scripts | [scripts](scripts) |

Key files:

- [engine.service.ts](services/api/src/engine.service.ts): auctions and payouts
- [resolver.service.ts](services/api/src/resolver.service.ts) and [ai.service.ts](services/api/src/ai.service.ts): AI resolution
- [chain.service.ts](services/api/src/chain.service.ts): stake escrow
- [program.ts](packages/sdk/src/program.ts): every program instruction

## Run it locally

Requires Node 22+ and pnpm 10. Locally it runs on a simulation ledger that follows the program's rules, so no Solana setup is needed.

```bash
pnpm install
pnpm build
ADMIN_TOKEN=local-review-token pnpm --filter @backr/api start   # http://127.0.0.1:8787 (set PORT to change)
pnpm --filter @backr/agent-fair-value start                     # optional: a market maker
```

Optional settings:

- `GEMINI_API_KEY` turns on the AI agent. Without it, the create form and manual review still work.
- `DISPUTE_SECS=10` shortens the dispute window for a quick demo.
- The review queue is at `#/review` and uses `ADMIN_TOKEN`.
- **Strava:** set `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `STRAVA_REDIRECT_URI`, `STRAVA_TOKEN_KEY` and `STRAVA_WEB_RETURN_URL`. For activity updates, also point a webhook at `/api/integrations/strava/webhook` and set `STRAVA_WEBHOOK_VERIFY_TOKEN` and `STRAVA_SUBSCRIPTION_ID`.

To check the code, run `pnpm typecheck`, `pnpm test` and `pnpm --filter @backr/web build`.

### Running on devnet

To run against devnet, set `CHAIN_MODE=solana`. The program builds with Anchor 1.2.1, Solana CLI 4.1.2 and `cargo-build-sbf` 4.2.0 (sBPFv3).

```bash
anchor build --arch v3 --tools-version v1.57
cargo test -p backr --lib            # matching unit tests
anchor test                          # localnet integration and solvency tests
anchor deploy --provider.cluster devnet
```

Then, in order:

1. Copy `target/idl/backr.json` to `packages/sdk/src/idl/`.
2. Run `PROGRAM_ID=<id> pnpm bootstrap:devnet` straight away, because anyone can call `init_config` once.
   - It creates the admin, keeper and agent keys, a test USDC mint and the treasury.
   - It prints the `.env` lines to add.
3. Keep at least 2 SOL in the keeper wallet, because it pays every network fee.

| | `CHAIN_MODE=sim` | `CHAIN_MODE=solana` |
|---|---|---|
| Balances | SQLite ledger | Devnet SPL token accounts |
| Orders, clearing, payouts | Simulation of the program rules | Anchor program transactions |
| Creator stake | Simulation ledger | Keeper-held escrow token account |
| Evidence and review | API database | API database, with the result hash on-chain |

## Limits and next steps

This is a devnet build using test USDC. It has no fiat deposits, withdrawals or KYC.

- **The stake escrow is custodial.** On devnet the keeper holds creator stakes in an escrow account. The account is visible on-chain, but the keeper controls it.
- **Some rules are API-only.** The NO cap and the creator trading rule are enforced by the API. Someone calling the program directly could bypass them.

Before mainnet:

- a stake vault held by the program, with the NO cap checked in `place_order`
- dispute bonds held on-chain
- `init_config` locked to the upgrade authority
- a security audit
