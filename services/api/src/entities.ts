/**
 * TypeORM entities (SQLite). In sim mode the database is the ledger; in solana mode it is an index
 * mirroring on-chain state, computed with the same pure functions as the program (@backr/shared).
 */
import { Column, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn } from "typeorm";
import type { CommitmentCategory, CommitmentEvidenceSource, MarketClass, MarketStatus, OrderStatus, ReviewStatus, SideName } from "@backr/shared";

@Entity("markets")
@Index(["marketNonce", "status"])
export class MarketEntity {
  @PrimaryColumn("text") id: string;
  @Column("integer") marketNonce: number;
  @Column("integer") templateId: number;
  @Column("text") paramsHex: string;
  @Column("text") question: string;
  @Column("text") window: string;
  @Column("text") rules: string;
  /** wall-clock estimate of the window end (ms) */
  @Column("integer") closeAt: number;
  /** On-chain close timestamp in seconds. */
  @Column("integer") chainCloseTs: number;
  @Column("integer") fairTick: number;
  @Column("text") commentary: string;
  @Column("text") status: MarketStatus;
  @Column("boolean", { default: false }) onchain: boolean;
  @Column("text", { nullable: true }) address: string | null;
  @Column("integer", { default: 0 }) currentRound: number;
  @Column("integer", { nullable: true }) roundStartAt: number | null;
  @Column("integer", { nullable: true }) roundEndsAt: number | null;
  @Column("integer", { default: 0 }) roundOrders: number;
  @Column("integer", { nullable: true }) lastPrice: number | null;
  @Column("simple-json") yesBook: number[];
  @Column("simple-json") noBook: number[];
  @Column("integer", { default: 0 }) matchedVolume: number;
  /** mirrored vault balance (base units) */
  @Column("integer", { default: 0 }) vault: number;
  @Column("text", { nullable: true }) outcome: "YES" | "NO" | null;
  @Column("text", { nullable: true }) resolutionReason: string | null;
  @Column("text", { nullable: true }) evidenceHash: string | null;
  @Column("integer", { nullable: true }) closedAt: number | null;
  @Column("integer", { nullable: true }) proposedAt: number | null;
  @Column("integer", { nullable: true }) finalizeAt: number | null;
  @Column("integer", { default: 0 }) voidPool: number;
  @Column("integer", { default: 0 }) voidBasis: number;
  @Column("integer", { default: 0 }) totalCostBasis: number;
  /** telegram chatId -> messageId of the market post */
  @Column("simple-json") telegram: Record<string, number>;
  @Column("integer") createdAt: number;
  @Column("text", { nullable: true }) creator: string | null;
  @Column("text", { nullable: true }) category: CommitmentCategory | null;
  @Column("text", { nullable: true }) goal: string | null;
  @Column("real", { nullable: true }) target: number | null;
  @Column("text", { nullable: true }) unit: string | null;
  @Column("real", { nullable: true }) progress: number | null;
  @Column("text", { nullable: true }) evidenceRule: string | null;
  @Column("text", { nullable: true }) evidenceSource: CommitmentEvidenceSource | null;
  @Column("integer", { nullable: true }) evidenceSyncedAt: number | null;
  /** Private Strava activity summaries for reviewer inspection. Never exposed in MarketDto. */
  @Column("simple-json", { nullable: true }) stravaEvidence: { athleteId: string; activities: { id: number; startDate: string; distanceMeters: number }[] } | null;
  @Column("integer", { nullable: true }) creatorStake: number | null;
  @Column("boolean", { default: false }) stakeSettled: boolean;
  @Column("text", { nullable: true }) reviewStatus: ReviewStatus | null;
  @Column("text", { nullable: true }) aiVerdict: SideName | "INCONCLUSIVE" | null;
  @Column("text", { nullable: true }) aiReason: string | null;
  @Column("real", { nullable: true }) aiConfidence: number | null;
  @Column("text", { nullable: true }) aiEvidence: string | null;
  /** 1 = own effort, 2 = judged by a public third party */
  @Column("integer", { default: 1 }) marketClass: MarketClass;
  /** latest time the result should be known (ms) */
  @Column("integer", { nullable: true }) resolveBy: number | null;
  @Column("text", { nullable: true }) resolutionUrl: string | null;
  @Column("text", { nullable: true }) resolutionCriteria: string | null;
  @Column("text", { nullable: true }) entityUrl: string | null;
  @Column("text", { nullable: true }) challengeCode: string | null;
  /** last time the resolver agent checked this market (ms) */
  @Column("integer", { nullable: true }) resolveCheckedAt: number | null;
  @Column("text", { nullable: true }) disputeBy: string | null;
  @Column("text", { nullable: true }) disputeReason: string | null;
  @Column("integer", { default: 0 }) disputeBond: number;
}

@Entity("commitment_proofs")
@Index(["marketId", "createdAt"])
export class CommitmentProofEntity {
  @PrimaryColumn("text") id: string;
  @Column("text") marketId: string;
  @Column("text") wallet: string;
  @Column("real") value: number;
  @Column("text") note: string;
  @Column("text", { nullable: true }) evidenceUrl: string | null;
  @Column("text", { default: "manual" }) source: CommitmentEvidenceSource;
  @Column("integer") createdAt: number;
}

export type ProofMime = "image/png" | "image/jpeg" | "application/pdf" | "video/mp4" | "video/quicktime" | "video/webm";

@Entity("commitment_files")
export class CommitmentFileEntity {
  @PrimaryColumn("text") id: string;
  @Column("text") marketId: string;
  @Column("text") wallet: string;
  @Column("text") mime: ProofMime;
  @Column("integer") bytes: number;
  @Column("text") sha256: string;
  @Column("integer") createdAt: number;
}

@Entity("strava_connections")
@Index(["athleteId"])
export class StravaConnectionEntity {
  @PrimaryColumn("text") wallet: string;
  @Column("text") athleteId: string;
  @Column("text") accessToken: string;
  @Column("text") refreshToken: string;
  @Column("integer") expiresAt: number;
  @Column("integer") connectedAt: number;
}

@Entity("strava_auth_states")
export class StravaAuthStateEntity {
  @PrimaryColumn("text") state: string;
  @Column("text") wallet: string;
  @Column("integer") expiresAt: number;
}

@Entity("commitment_comments")
@Index(["marketId", "createdAt"])
export class CommitmentCommentEntity {
  @PrimaryColumn("text") id: string;
  @Column("text") marketId: string;
  @Column("text") wallet: string;
  @Column("text") text: string;
  @Column("integer") createdAt: number;
}

@Entity("rounds")
@Index(["marketId", "round"], { unique: true })
export class RoundEntity {
  @PrimaryColumn("text") id: string; // `${marketId}:${round}`
  @Column("text") marketId: string;
  @Column("integer") round: number;
  @Column("text") status: "cleared" | "voided";
  @Column("integer") price: number;
  @Column("integer") volume: number;
  @Column("integer") excessSide: number;
  @Column("integer") marginalTick: number;
  @Column("integer") ratioNum: number;
  @Column("integer") ratioDen: number;
  @Column("text", { nullable: true }) reason: string | null;
  @Column("integer") orders: number;
  @Column("integer") clearedAt: number;
}

@Entity("orders")
@Index(["marketId", "round"])
@Index(["wallet"])
export class OrderEntity {
  @PrimaryColumn("text") id: string;
  @Column("text") marketId: string;
  @Column("integer") marketNonce: number;
  @Column("integer") round: number;
  @Column("text") wallet: string;
  @Column("integer") nonce: number;
  @Column("integer") side: number; // 1 YES, 2 NO
  @Column("integer") limitTick: number;
  @Column("integer") qty: number;
  @Column("integer") escrow: number;
  @Column("integer", { default: 0 }) fill: number;
  @Column("integer", { default: 0 }) cost: number;
  @Column("integer", { default: 0 }) refund: number;
  @Column("text") status: OrderStatus;
  @Column("boolean", { default: false }) claimed: boolean;
  @Column("boolean", { default: false }) isAgent: boolean;
  @Column("text", { nullable: true }) signature: string | null;
  @Column("integer") createdAt: number;
}

@Entity("positions")
@Index(["wallet"])
export class PositionEntity {
  @PrimaryColumn("text") id: string; // `${marketId}:${wallet}`
  @Column("text") marketId: string;
  @Column("integer") marketNonce: number;
  @Column("text") wallet: string;
  @Column("integer", { default: 0 }) yesQty: number;
  @Column("integer", { default: 0 }) noQty: number;
  @Column("integer", { default: 0 }) yesCost: number;
  @Column("integer", { default: 0 }) noCost: number;
  @Column("integer", { default: 0 }) spent: number;
  @Column("integer", { default: 0 }) received: number;
  @Column("integer", { default: 0 }) volume: number;
  @Column("boolean", { default: false }) isAgent: boolean;
}

@Entity("wallets")
export class WalletEntity {
  @PrimaryColumn("text") wallet: string;
  @Column("text", { nullable: true }) name: string | null;
  @Column("boolean", { default: false }) isAgent: boolean;
  @Column("text", { nullable: true }) telegramId: string | null;
  @Column("text", { nullable: true }) telegramUsername: string | null;
  /** sim-mode ledger balance (base units) */
  @Column("integer", { default: 0 }) balance: number;
  @Column("integer") createdAt: number;
}

@Entity("agents")
export class AgentEntity {
  @PrimaryColumn("text") wallet: string;
  @Column("text") name: string;
  @Column("text") description: string;
  @Column("boolean", { default: false }) onchain: boolean;
  @Column("integer") registeredAt: number;
}

@Entity("activity")
@Index(["marketNonce"])
export class ActivityEntity {
  @PrimaryGeneratedColumn() id: number;
  @Column("text") kind: string;
  @Column("integer", { nullable: true }) marketNonce: number | null;
  @Column("text", { nullable: true }) marketId: string | null;
  @Column("text", { nullable: true }) wallet: string | null;
  @Column("boolean", { default: false }) isAgent: boolean;
  @Column("text") text: string;
  @Column("integer") createdAt: number;
}

@Entity("evidence")
export class EvidenceEntity {
  @PrimaryColumn("text") marketId: string;
  @Column("text") hash: string;
  @Column("text") raw: string;
  @Column("text") outcome: string;
  @Column("text") reason: string;
  @Column("integer") createdAt: number;
}

@Entity("telegram_chats")
export class TelegramChatEntity {
  @PrimaryColumn("text") chatId: string;
  @Column("text", { nullable: true }) title: string | null;
  @Column("text") type: string;
  @Column("boolean", { default: true }) active: boolean;
  @Column("integer") createdAt: number;
}

/** Short code carried in Telegram deep links (`startapp` is limited to 64 chars): market + source group. */
@Entity("links")
export class LinkEntity {
  @PrimaryColumn("text") code: string;
  @Column("text", { nullable: true }) marketId: string | null;
  @Column("text", { nullable: true }) chatId: string | null;
  @Column("integer") createdAt: number;
}

/** A wallet that plays with a Telegram group (joined via a group link or /join). */
@Entity("group_members")
@Index(["chatId"])
export class GroupMemberEntity {
  @PrimaryColumn("text") id: string; // `${chatId}:${wallet}`
  @Column("text") chatId: string;
  @Column("text") wallet: string;
  @Column("text", { nullable: true }) telegramId: string | null;
  @Column("integer") joinedAt: number;
}

/** A settled prediction: the side a wallet held when a market finalized ("Tobi called it"). */
@Entity("calls")
@Index(["wallet"])
@Index(["marketNonce"])
export class CallEntity {
  @PrimaryColumn("text") id: string; // `${marketId}:${wallet}`
  @Column("text") marketId: string;
  @Column("integer") marketNonce: number;
  @Column("text") wallet: string;
  @Column("text") question: string;
  @Column("text") side: "YES" | "NO";
  @Column("integer") shares: number;
  @Column("boolean") correct: boolean;
  /** realised P&L on this market in base units (received − spent) */
  @Column("integer") pnl: number;
  @Column("boolean", { default: false }) isAgent: boolean;
  @Column("integer") settledAt: number;
}

export const ENTITIES = [
  MarketEntity,
  CommitmentProofEntity,
  CommitmentFileEntity,
  CommitmentCommentEntity,
  StravaConnectionEntity,
  StravaAuthStateEntity,
  RoundEntity,
  OrderEntity,
  PositionEntity,
  WalletEntity,
  AgentEntity,
  ActivityEntity,
  EvidenceEntity,
  TelegramChatEntity,
  LinkEntity,
  GroupMemberEntity,
  CallEntity,
];
