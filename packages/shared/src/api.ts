/** REST/SSE contract shared by the service (`services/api`), the SDK, the web app and the agents. */

export type ChainMode = "sim" | "solana";
export type SideName = "YES" | "NO";

export type MarketStatus =
  | "proposed" // shown to users, not yet on-chain (lazy creation on first order)
  | "open"
  | "closed"
  | "result_proposed"
  | "finalized"
  | "voided"
  | "expired"; // closed without ever receiving an order

export interface MarketDto {
  id: string;
  marketNonce: number;
  templateId: number;
  templateCode: string;
  question: string;
  window: string;
  rules: string;
  status: MarketStatus;
  onchain: boolean;
  address: string | null;
  fairTick: number;
  commentary: string;
  /** last YES clearing tick, null before the first matched round */
  lastPrice: number | null;
  currentRound: number;
  /** ms epoch; null while waiting for the first order of a round */
  roundEndsAt: number | null;
  roundOrders: number;
  closeAt: number;
  outcome: SideName | null;
  resolutionReason: string | null;
  evidenceHash: string | null;
  proposedAt: number | null;
  finalizeAt: number | null;
  matchedVolume: number;
  createdAt: number;
  /** current-round demand per tick (micro-shares); index t-1 */
  book: { yes: number[]; no: number[] };
  commitment?: CommitmentDto;
}

export type CommitmentCategory = "Fitness" | "Learning" | "Building" | "Creative" | "Other";
export type CommitmentEvidenceSource = "manual" | "strava";
export interface CommitmentDto {
  creator: string;
  category: CommitmentCategory;
  goal: string;
  target: number;
  unit: string;
  progress: number;
  evidenceRule: string;
  evidenceSource: CommitmentEvidenceSource;
  evidenceSyncedAt: number | null;
  stake: number;
  reviewStatus: "tracking" | "awaiting_proof" | "under_review" | "disputed" | "resolved";
  aiVerdict: SideName | "INCONCLUSIVE" | null;
  aiReason: string | null;
  aiConfidence: number | null;
  disputeBy: string | null;
  disputeReason: string | null;
  disputeBond: number;
}

export interface CommitmentDraft {
  goal: string;
  target: number;
  unit: string;
  deadline: number;
  evidenceRule: string;
  question: string;
  rules: string;
  aiAssisted: boolean;
}

export interface CommitmentProofDto {
  id: string;
  marketId: string;
  wallet: string;
  value: number;
  note: string;
  evidenceUrl: string | null;
  source?: CommitmentEvidenceSource;
  createdAt: number;
}
export interface CommitmentCommentDto {
  id: string;
  marketId: string;
  wallet: string;
  text: string;
  createdAt: number;
}
export interface MarketEvidenceDto {
  marketId: string;
  hash: string;
  raw: string;
  outcome: string;
  reason: string;
  createdAt: number;
}

export interface CreatorProfileDto {
  wallet: string;
  created: number;
  settled: number;
  completed: number;
  completionRate: number | null;
  markets: MarketDto[];
}

export function commitmentMessage(action: string, wallet: string, payload: string, ts: number): string {
  return `backr\n${action}\n${wallet}\n${ts}\n${payload}`;
}

export interface RoundDto {
  marketId: string;
  round: number;
  status: "cleared" | "voided";
  price: number;
  volume: number;
  excessSide: 0 | 1 | 2;
  reason: string | null;
  orders: number;
  clearedAt: number;
}

export type OrderStatus = "open" | "filled" | "partial" | "unfilled" | "voided";

export interface OrderDto {
  id: string;
  marketId: string;
  question: string;
  round: number;
  wallet: string;
  displayName: string;
  side: SideName;
  limitTick: number;
  qty: number;
  escrow: number;
  fill: number;
  cost: number;
  refund: number;
  status: OrderStatus;
  isAgent: boolean;
  signature: string | null;
  createdAt: number;
}

export interface PositionDto {
  marketId: string;
  question: string;
  marketNonce: number;
  wallet: string;
  yesQty: number;
  noQty: number;
  /** base units paid for the open shares */
  cost: number;
  /** base units received so far (merges, redemptions, void refunds) */
  received: number;
  /** base units paid for all fills ever */
  spent: number;
  marketStatus: MarketStatus;
  lastPrice: number | null;
  outcome: SideName | null;
  /** mark-to-market value of open shares, base units */
  value: number;
  pnl: number;
}

export interface LeaderRow {
  wallet: string;
  name: string;
  isAgent: boolean;
  pnl: number;
  volume: number;
  orders: number;
}

export interface LeaderboardDto {
  humans: LeaderRow[];
  agents: LeaderRow[];
  totals: { humans: { pnl: number; volume: number }; agents: { pnl: number; volume: number } };
}

export type ActivityKind =
  | "market_new"
  | "round_cleared"
  | "round_voided"
  | "market_closed"
  | "result_proposed"
  | "finalized"
  | "market_voided"
  | "order"
  | "agent_note";

export interface ActivityDto {
  id: number;
  kind: ActivityKind;
  marketNonce: number | null;
  marketId: string | null;
  wallet: string | null;
  isAgent: boolean;
  text: string;
  createdAt: number;
}

export interface AgentDto {
  wallet: string;
  name: string;
  description: string;
  onchain: boolean;
  registeredAt: number;
  pnl: number;
  volume: number;
  orders: number;
}

export interface WalletDto {
  wallet: string;
  usdc: number;
  mode: ChainMode;
  isAgent: boolean;
  name: string | null;
}

export interface ConfigDto {
  mode: ChainMode;
  cluster: string;
  rpcUrl: string;
  programId: string | null;
  usdcMint: string | null;
  roundSecs: number;
  feeBps: number;
  disputeSecs: number;
  maxQtyPerOrder: number;
  botUsername: string | null;
  miniAppShortName: string | null;
  webAppUrl: string | null;
}

export interface PrepareOrderRequest {
  marketId: string;
  wallet: string;
  side: SideName;
  limitTick: number;
  /** micro-shares */
  qty: number;
}

export interface PrepareAgentRequest {
  wallet: string;
  name: string;
  description: string;
}

export interface PrepareResponse {
  intentId: string;
  mode: ChainMode;
  /** sim mode: UTF-8 message to sign with the wallet (ed25519) */
  message?: string;
  /** solana mode: base64 legacy transaction, fee payer = keeper, already partially signed by the keeper */
  tx?: string;
  expiresAt: number;
}

export interface SubmitRequest {
  intentId: string;
  /** sim mode: base58 ed25519 signature of `message` */
  signature?: string;
  /** solana mode: base64 fully signed transaction */
  signedTx?: string;
}

export interface SubmitResponse {
  ok: true;
  signature: string | null;
  order?: OrderDto;
  agent?: AgentDto;
}

export interface AgentNoteRequest {
  wallet: string;
  marketId: string | null;
  text: string;
  /** ms epoch, must be within 2 minutes */
  ts: number;
  /** base58 signature of `agentNoteMessage(...)` */
  signature: string;
}

export function agentNoteMessage(r: Pick<AgentNoteRequest, "wallet" | "marketId" | "text" | "ts">): string {
  return `backr-agent-note\n${r.wallet}\n${r.marketId ?? "-"}\n${r.ts}\n${r.text}`;
}

export interface StreamEvent {
  type: "market" | "round" | "order" | "activity";
  marketNonce?: number;
  marketId?: string;
}

/** One-tap order price: last clearing or opening reference price plus 2¢ on the chosen side. */
export function oneTapTick(m: Pick<MarketDto, "lastPrice" | "fairTick">, side: SideName): number {
  const yes = m.lastPrice ?? m.fairTick;
  const base = side === "YES" ? yes : 100 - yes;
  return Math.min(99, Math.max(1, base + 2));
}

/** Displayed YES/NO prices (cents) for a market. */
export function displayPrices(m: Pick<MarketDto, "lastPrice" | "fairTick">): { yes: number; no: number } {
  const yes = m.lastPrice ?? m.fairTick;
  return { yes, no: 100 - yes };
}

export const DEFAULT_ONE_TAP_SHARES = 5;

export function formatUsdc(base: number, digits = 2): string {
  return (base / 1_000_000).toFixed(digits);
}
export function formatShares(micro: number): string {
  const s = micro / 1_000_000;
  return Number.isInteger(s) ? String(s) : s.toFixed(2);
}

// ------------------------------------------------------------------ groups (Telegram)

/** What a short Telegram deep-link code points at. */
export interface LinkDto {
  code: string;
  marketId: string | null;
  group: { title: string | null } | null;
}

export interface GroupStandingDto {
  wallet: string;
  name: string;
  correct: number;
  calls: number;
  pnl: number;
}

export interface GroupLeaderboardDto {
  title: string | null;
  members: number;
  /** e.g. "this weekend" */
  periodLabel: string;
  period: GroupStandingDto[];
  allTime: GroupStandingDto[];
}

export function joinGroupMessage(wallet: string, code: string): string {
  return `backr-join-group
${wallet}
${code}`;
}
