/** Environment configuration (see .env.example at the repo root). */
import { resolve } from "node:path";

const env = process.env;
const num = (v: string | undefined, d: number) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
const repoRoot = resolve(import.meta.dirname, "..", "..", "..");
/** paths in .env are relative to the repo root (the API itself runs from services/api) */
const path = (v: string | undefined, ...d: string[]) => (v ? resolve(repoRoot, v) : resolve(repoRoot, ...d));

export const config = {
  port: num(env.PORT, 8787),
  host: env.HOST ?? "0.0.0.0",
  repoRoot,
  dbPath: path(env.DB_PATH, "data", "backr.sqlite"),
  proofDir: path(env.PROOF_DIR, "data", "proofs"),
  webDist: path(env.WEB_DIST, "apps", "web", "dist"),
  publicUrl: env.PUBLIC_URL ?? null, // e.g. https://backr.example.com (used for links)
  adminToken: env.ADMIN_TOKEN ?? "",

  /** "sim" runs the full product against an off-chain ledger that mirrors the program; "solana" uses devnet. */
  chainMode: (env.CHAIN_MODE === "solana" ? "solana" : "sim") as "sim" | "solana",
  cluster: env.SOLANA_CLUSTER ?? "devnet",
  rpcUrl: env.RPC_URL ?? "https://api.devnet.solana.com",
  programId: env.PROGRAM_ID || null,
  usdcMint: env.USDC_MINT || null,
  treasury: env.TREASURY || null, // treasury token account (defaults to admin ATA via faucet script)
  keeperKeypair: path(env.KEEPER_KEYPAIR, "keys", "keeper.json"),
  adminKeypair: path(env.ADMIN_KEYPAIR, "keys", "admin.json"),
  idlPath: path(env.IDL_PATH, "packages", "sdk", "src", "idl", "backr.json"),

  roundSecs: num(env.ROUND_SECS, 60),
  disputeSecs: num(env.DISPUTE_SECS, 120),
  feeBps: num(env.FEE_BPS, 200),
  maxQtyPerOrder: num(env.MAX_SHARES_PER_ORDER, 500) * 1_000_000,
  maxOrdersPerWalletPerRound: num(env.MAX_ORDERS_PER_WALLET_PER_ROUND, 4),
  dustBuffer: num(env.DUST_BUFFER, 10_000),
  faucetAmount: num(env.FAUCET_USDC, 100) * 1_000_000,

  /** shortest allowed time from publishing to trading close (lower it for demos) */
  minDeadlineSecs: num(env.MIN_DEADLINE_SECS, 3600),
  /** minimum creator stake in base units; outstanding NO shares are capped by the stake */
  minCreatorStake: num(env.MIN_CREATOR_STAKE, 5) * 1_000_000,
  /** NO cap as a fraction of the stake for markets that only a human can review */
  manualNoCapRatio: num(env.MANUAL_NO_CAP_RATIO, 0.5),
  /** sim-mode wallet that receives fees and forfeited stakes */
  treasuryWallet: env.SIM_TREASURY_WALLET ?? "Backr1Treasury1111111111111111111111111111",

  ai: {
    apiKey: env.GEMINI_API_KEY || env.GOOGLE_API_KEY || "",
    enabled: !!(env.GEMINI_API_KEY || env.GOOGLE_API_KEY),
    model: env.GEMINI_MODEL ?? "gemini-3.8-flash",
    /** the agent proposes a result itself at or above this confidence */
    autoResolveConfidence: num(env.AI_AUTO_RESOLVE_CONFIDENCE, 0.8),
    /** how often the agent re-checks a results page while waiting for it (seconds) */
    recheckSecs: num(env.AI_RECHECK_SECS, 300),
  },

  strava: {
    clientId: env.STRAVA_CLIENT_ID ?? "",
    clientSecret: env.STRAVA_CLIENT_SECRET ?? "",
    redirectUri: env.STRAVA_REDIRECT_URI ?? "",
    webReturnUrl: env.STRAVA_WEB_RETURN_URL ?? "http://localhost:8787/#/create",
    tokenKey: env.STRAVA_TOKEN_KEY ?? "",
    webhookVerifyToken: env.STRAVA_WEBHOOK_VERIFY_TOKEN ?? "",
    subscriptionId: env.STRAVA_SUBSCRIPTION_ID ?? "",
  },

  telegram: {
    token: env.TELEGRAM_BOT_TOKEN ?? "",
    mode: (env.TELEGRAM_MODE ?? "polling") as "polling" | "webhook",
    webhookSecret: env.TELEGRAM_WEBHOOK_SECRET ?? "",
    botUsername: env.TELEGRAM_BOT_USERNAME || null,
    miniAppShortName: env.TELEGRAM_MINIAPP_SHORTNAME || null,
    webAppUrl: env.WEBAPP_URL || null,
  },
};

export type AppConfig = typeof config;
