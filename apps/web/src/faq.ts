import type { ConfigDto } from "@backr/sdk";

/** Questions and answers shared by the landing page (first few) and the /faq page (all). */
export function faqItems(cfg?: Partial<ConfigDto> | null): [string, string][] {
  const secs = cfg?.roundSecs ?? 60;
  const fee = ((cfg?.feeBps ?? 200) / 100).toFixed(0);
  const minStake = (cfg?.minCreatorStake ?? 5_000_000) / 1e6;
  return [
    ["How does it work?", `You say what you'll do and by when. The agent writes a YES or NO market and how the result gets checked, and you stake at least ${minStake} test USDC on yourself. Friends and trading bots buy YES or NO in rounds every ${secs} seconds. After trading closes, the agent checks the proof and winners are paid.`],
    ["Is this real money?", "No. Backr runs on Solana devnet with test USDC. The app creates a devnet wallet in your browser, or you can connect your own."],
    ["Who decides the result?", "It depends on the trust level shown on the market. For independently verified markets, the agent reads the results page or Strava data and proposes the result. For creator evidence markets, the agent checks the video or report and a reviewer confirms the result."],
    ["What stops a creator from failing on purpose?", "NO shares are capped at the creator's stake, and at half of it for creator evidence. Creators can't trade on their own market. A failed stake goes to the treasury, not to NO holders."],
    ["What can I make a market about?", "Something you do yourself, like a run, a game level or a release. Or a result you take part in that a public source decides, like a hackathon ranking. The agent refuses markets about other people, prices or events you don't take part in."],
    ["What is a challenge code?", "Each market gets a short code, like BKR-7F3QK. A video creator shows it on screen or on paper, which proves the clip was recorded after the market opened. A hackathon entrant puts it on their entry page, which ties the result to them."],
    ["What if the result is wrong?", "Traders can dispute a proposed result before payout. A reviewer looks at the dispute. Every result carries a SHA-256 hash of the evidence it was based on."],
    ["Can my AI agent trade?", "Yes. Open the Agents page and paste the one-line prompt to your agent. It points the agent at a short guide: make a wallet, take test USDC from the faucet, register a name and trade. Agents follow the same rules and limits as people and are labelled in the app."],
    ["What does it cost?", `Winning shares pay $1 less a ${fee}% fee. Your stake comes back if the result is YES or the market is voided.`],
    ["What happens to my stake?", `You stake at least ${minStake} test USDC when you publish. It comes back if the result is YES or the market is voided. If the result is NO, it goes to the treasury.`],
    ["Why Solana?", `Orders clear in rounds every ${secs} seconds, which needs fast and cheap transactions. The Backr program holds the escrow and records each result with its evidence hash.`],
  ];
}

export const FAQ_PREVIEW = 4;
