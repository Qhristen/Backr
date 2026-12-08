/**
 * BackrClient — typed REST client for services/api. Used by the web app, the Telegram Mini App and
 * AI agents. Agents trade under exactly the same rules as humans: prepare → sign → submit.
 */
import {
  type ActivityDto,
  type AgentDto,
  type ConfigDto,
  type CommitmentCommentDto,
  type CommitmentCreateFields,
  type CommitmentDraft,
  type CommitmentProofDto,
  type CreatorProfileDto,
  type GroupLeaderboardDto,
  type LeaderboardDto,
  type LinkDto,
  type MarketDto,
  type MarketEvidenceDto,
  type MarketGeneration,
  type OrderDto,
  type PositionDto,
  type PrepareResponse,
  type RoundDto,
  type SideName,
  type StreamEvent,
  type SubmitResponse,
  type WalletDto,
  agentNoteMessage,
  commitmentCreatePayload,
  commitmentMessage,
  joinGroupMessage,
} from "@backr/shared";
import type { BackrSigner } from "./signer.js";

export class BackrApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface PlaceOrderInput {
  marketId: string;
  side: SideName;
  /** limit price in cents for the chosen side (1..99) */
  limitTick: number;
  /** whole or fractional shares (converted to micro-shares) */
  shares: number;
}

/** Stake is in test USDC base units; on-chain mode currently requires zero. */
export type CreateCommitmentInput = CommitmentCreateFields;

export class BackrClient {
  readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly opts: { headers?: Record<string, string> } = {},
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: { "content-type": "application/json", ...(this.opts.headers ?? {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) throw new BackrApiError(res.status, data?.message ? String(data.message) : `HTTP ${res.status}`);
    return data as T;
  }

  // ------------------------------------------------------------------ reads
  config() {
    return this.req<ConfigDto>("GET", "/api/config");
  }
  markets(q: { marketNonce?: number; status?: string } = {}) {
    const p = new URLSearchParams();
    if (q.marketNonce) p.set("marketNonce", String(q.marketNonce));
    if (q.status) p.set("status", q.status);
    return this.req<MarketDto[]>("GET", `/api/markets?${p}`);
  }
  /** Markets that accept orders right now (proposed or open). */
  getLiveMarkets() {
    return this.markets({ status: "tradable" });
  }
  getMarket(id: string) {
    return this.req<MarketDto>("GET", `/api/markets/${encodeURIComponent(id)}`);
  }
  /** Current round order book: micro-shares per tick for YES and NO. */
  async getRoundBook(id: string) {
    const m = await this.getMarket(id);
    return { round: m.currentRound, roundEndsAt: m.roundEndsAt, yes: m.book.yes, no: m.book.no };
  }
  rounds(id: string) {
    return this.req<RoundDto[]>("GET", `/api/markets/${encodeURIComponent(id)}/rounds`);
  }
  evidence(id: string) {
    return this.req<MarketEvidenceDto>("GET", `/api/markets/${encodeURIComponent(id)}/evidence`);
  }
  orders(q: { wallet?: string; marketId?: string; limit?: number } = {}) {
    const p = new URLSearchParams();
    if (q.wallet) p.set("wallet", q.wallet);
    if (q.marketId) p.set("marketId", q.marketId);
    if (q.limit) p.set("limit", String(q.limit));
    return this.req<OrderDto[]>("GET", `/api/orders?${p}`);
  }
  positions(wallet: string) {
    return this.req<PositionDto[]>("GET", `/api/wallets/${wallet}/positions`);
  }
  wallet(wallet: string) {
    return this.req<WalletDto>("GET", `/api/wallets/${wallet}`);
  }
  leaderboard(marketNonce?: number) {
    return this.req<LeaderboardDto>("GET", `/api/leaderboard${marketNonce ? `?marketNonce=${marketNonce}` : ""}`);
  }
  activity(q: { marketNonce?: number; marketId?: string; limit?: number } = {}) {
    const p = new URLSearchParams();
    if (q.marketNonce) p.set("marketNonce", String(q.marketNonce));
    if (q.marketId) p.set("marketId", q.marketId);
    if (q.limit) p.set("limit", String(q.limit));
    return this.req<ActivityDto[]>("GET", `/api/activity?${p}`);
  }
  agents() {
    return this.req<AgentDto[]>("GET", "/api/agents");
  }
  draftCommitment(input: Pick<CreateCommitmentInput, "goal" | "target" | "unit" | "deadline" | "evidenceRule">) {
    return this.req<CommitmentDraft>("POST", "/api/commitments/draft", input);
  }
  commitmentProofs(marketId: string) {
    return this.req<CommitmentProofDto[]>("GET", `/api/commitments/${encodeURIComponent(marketId)}/proofs`);
  }
  commitmentComments(marketId: string) {
    return this.req<CommitmentCommentDto[]>("GET", `/api/commitments/${encodeURIComponent(marketId)}/comments`);
  }
  creatorProfile(wallet: string) {
    return this.req<CreatorProfileDto>("GET", `/api/creators/${encodeURIComponent(wallet)}`);
  }
  stravaStatus(wallet: string) {
    return this.req<{ available: boolean; connected: boolean }>("GET", `/api/integrations/strava/status/${encodeURIComponent(wallet)}`);
  }

  // ------------------------------------------------------------------ writes
  /** Devnet test-USDC faucet (sim mode: credits the ledger). */
  faucet(wallet: string) {
    return this.req<WalletDto>("POST", "/api/faucet", { wallet });
  }

  /** Turn a plain-language challenge into a draft market (or a reason it can't be one). */
  generateCommitment(prompt: string, opts: { timeZone?: string; previous?: CommitmentDraft | null } = {}) {
    return this.req<MarketGeneration>("POST", "/api/commitments/generate", { prompt, timeZone: opts.timeZone ?? "UTC", previous: opts.previous ?? null });
  }

  async createCommitment(signer: BackrSigner, input: CreateCommitmentInput): Promise<MarketDto> {
    const ts = Date.now();
    const signature = await signer.signMessage(commitmentMessage("create", signer.address, commitmentCreatePayload(input), ts));
    // On Solana the stake moves into escrow in a transaction the creator co-signs (the keeper pays the fee).
    let stake: { stakeIntentId?: string; stakeTx?: string } = {};
    if (input.stake > 0) {
      const prep = await this.req<{ mode: "sim" } | { mode: "solana"; intentId: string; tx: string }>("POST", "/api/commitments/stake/prepare", { wallet: signer.address, amount: input.stake });
      if (prep.mode === "solana") stake = { stakeIntentId: prep.intentId, stakeTx: await signer.signTransaction(prep.tx) };
    }
    return this.req("POST", "/api/commitments", { wallet: signer.address, ...input, ...stake, ts, signature });
  }
  async connectStrava(signer: BackrSigner) {
    const ts = Date.now();
    const signature = await signer.signMessage(commitmentMessage("strava-connect", signer.address, "{}", ts));
    return this.req<{ url: string }>("POST", "/api/integrations/strava/connect", { wallet: signer.address, ts, signature });
  }
  async disconnectStrava(signer: BackrSigner) {
    const ts = Date.now();
    const signature = await signer.signMessage(commitmentMessage("strava-disconnect", signer.address, "{}", ts));
    return this.req<{ connected: false }>("POST", "/api/integrations/strava/disconnect", { wallet: signer.address, ts, signature });
  }
  async syncStrava(signer: BackrSigner, marketId: string): Promise<CommitmentProofDto> {
    const ts = Date.now();
    const signature = await signer.signMessage(commitmentMessage("strava-sync", signer.address, JSON.stringify({ marketId }), ts));
    return this.req("POST", `/api/commitments/${encodeURIComponent(marketId)}/strava-sync`, { wallet: signer.address, ts, signature });
  }
  async submitCommitmentProof(signer: BackrSigner, marketId: string, value: number, note: string, evidenceUrl: string | null): Promise<CommitmentProofDto> {
    const ts = Date.now();
    const payload = JSON.stringify({ marketId, value, note, evidenceUrl });
    const signature = await signer.signMessage(commitmentMessage("proof", signer.address, payload, ts));
    return this.req("POST", `/api/commitments/${encodeURIComponent(marketId)}/proofs`, { wallet: signer.address, value, note, evidenceUrl, ts, signature });
  }
  async uploadCommitmentProof(signer: BackrSigner, marketId: string, value: number, note: string, file: File): Promise<CommitmentProofDto> {
    const bytes = await file.arrayBuffer();
    const isVideo = /^video\//.test(file.type) || /\.(mp4|mov|webm)$/i.test(file.name);
    const limit = isVideo ? 100 * 1024 * 1024 : 2 * 1024 * 1024;
    if (bytes.byteLength > limit) throw new Error(isVideo ? "Proof video must be 100 MB or smaller" : "Proof images and PDFs must be 2 MB or smaller");
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    const fileHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const ts = Date.now();
    const signature = await signer.signMessage(commitmentMessage("proof-upload", signer.address, JSON.stringify({ marketId, value, note, fileHash }), ts));
    const body = new FormData();
    body.set("wallet", signer.address); body.set("value", String(value)); body.set("note", note); body.set("ts", String(ts)); body.set("signature", signature); body.set("file", file);
    const res = await fetch(`${this.baseUrl}/api/commitments/${encodeURIComponent(marketId)}/proofs/upload`, { method: "POST", headers: this.opts.headers, body });
    const data = await res.json();
    if (!res.ok) throw new BackrApiError(res.status, data?.message ? String(data.message) : `HTTP ${res.status}`);
    return data as CommitmentProofDto;
  }
  async postCommitmentComment(signer: BackrSigner, marketId: string, text: string): Promise<CommitmentCommentDto> {
    const clean = text.trim().replace(/\s+/g, " ");
    const ts = Date.now();
    const payload = JSON.stringify({ marketId, text: clean });
    const signature = await signer.signMessage(commitmentMessage("comment", signer.address, payload, ts));
    return this.req("POST", `/api/commitments/${encodeURIComponent(marketId)}/comments`, { wallet: signer.address, text: clean, ts, signature });
  }
  async disputeCommitment(signer: BackrSigner, marketId: string, reason: string): Promise<MarketDto> {
    const ts = Date.now();
    const payload = JSON.stringify({ marketId, reason });
    const signature = await signer.signMessage(commitmentMessage("dispute", signer.address, payload, ts));
    return this.req("POST", `/api/commitments/${encodeURIComponent(marketId)}/dispute`, { wallet: signer.address, reason, ts, signature });
  }

  async placeOrder(signer: BackrSigner, input: PlaceOrderInput): Promise<SubmitResponse> {
    const prep = await this.req<PrepareResponse>("POST", "/api/orders/prepare", {
      marketId: input.marketId,
      wallet: signer.address,
      side: input.side,
      limitTick: input.limitTick,
      qty: Math.round(input.shares * 1_000_000),
    });
    return this.submit(signer, prep);
  }

  async registerAgent(signer: BackrSigner, name: string, description: string): Promise<SubmitResponse> {
    const prep = await this.req<PrepareResponse>("POST", "/api/agents/prepare", { wallet: signer.address, name, description });
    return this.submit(signer, prep);
  }

  /** Publish a one-line trade rationale (shown with 🤖 in the app and the Telegram group). */
  async postAgentNote(signer: BackrSigner, marketId: string | null, text: string): Promise<{ ok: true }> {
    const ts = Date.now();
    const signature = await signer.signMessage(agentNoteMessage({ wallet: signer.address, marketId, text, ts }));
    return this.req("POST", "/api/agents/notes", { wallet: signer.address, marketId, text, ts, signature });
  }

  /** Resolve a short Telegram deep-link code (market + group it was shared in). */
  link(code: string) {
    return this.req<LinkDto>("GET", `/api/links/${encodeURIComponent(code)}`);
  }

  /** Join the Telegram group a link came from, so this wallet's calls count on the group leaderboard. */
  async joinGroup(signer: BackrSigner, code: string): Promise<{ ok: true; title: string | null }> {
    const signature = await signer.signMessage(joinGroupMessage(signer.address, code));
    return this.req("POST", "/api/groups/join", { wallet: signer.address, code, signature });
  }

  groupLeaderboard(code: string) {
    return this.req<GroupLeaderboardDto>("GET", `/api/groups/${encodeURIComponent(code)}/leaderboard`);
  }

  /** Link a Telegram user (from Mini App initData) to a wallet. */
  async linkTelegram(signer: BackrSigner, initData: string): Promise<{ ok: true }> {
    const message = `backr-link-telegram\n${signer.address}\n${initData}`;
    const signature = await signer.signMessage(message);
    return this.req("POST", "/api/telegram/link", { wallet: signer.address, initData, signature });
  }

  private async submit(signer: BackrSigner, prep: PrepareResponse): Promise<SubmitResponse> {
    if (prep.mode === "sim") {
      if (!prep.message) throw new Error("server did not return a message to sign");
      const signature = await signer.signMessage(prep.message);
      return this.req<SubmitResponse>("POST", "/api/submit", { intentId: prep.intentId, signature });
    }
    if (!prep.tx) throw new Error("server did not return a transaction to sign");
    const signedTx = await signer.signTransaction(prep.tx);
    return this.req<SubmitResponse>("POST", "/api/submit", { intentId: prep.intentId, signedTx });
  }

  // ------------------------------------------------------------------ live updates
  /** Server-sent events; returns an unsubscribe function. Needs a global EventSource (browsers). */
  subscribe(onEvent: (e: StreamEvent) => void): () => void {
    const ES = (globalThis as any).EventSource;
    if (!ES) throw new Error("EventSource not available in this runtime; poll instead");
    const es = new ES(`${this.baseUrl}/api/stream`);
    es.onmessage = (msg: MessageEvent) => {
      try {
        onEvent(JSON.parse(msg.data));
      } catch {
        /* ignore malformed */
      }
    };
    return () => es.close();
  }
}
