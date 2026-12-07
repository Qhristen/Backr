import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { TemplateId } from "@backr/shared";
import { config } from "./config.js";
import { CommitmentProofEntity, StravaAuthStateEntity, StravaConnectionEntity } from "./entities.js";
import { EngineService, HttpishError } from "./engine.service.js";
import { EventsService } from "./events.service.js";

type StravaActivity = {
  id: number;
  distance?: number;
  sport_type?: string;
  type?: string;
  start_date?: string;
  manual?: boolean;
};

@Injectable()
export class StravaService {
  private readonly logger = new Logger(StravaService.name);
  private readonly recentEvents = new Map<string, number>();
  private readonly key: Buffer | null;
  readonly enabled: boolean;

  constructor(
    @InjectRepository(StravaConnectionEntity) private readonly connections: Repository<StravaConnectionEntity>,
    @InjectRepository(StravaAuthStateEntity) private readonly states: Repository<StravaAuthStateEntity>,
    @InjectRepository(CommitmentProofEntity) private readonly proofs: Repository<CommitmentProofEntity>,
    private readonly engine: EngineService,
    private readonly events: EventsService,
  ) {
    const hex = config.strava.tokenKey;
    this.key = /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, "hex") : null;
    this.enabled = !!(this.key && config.strava.clientId && config.strava.clientSecret && config.strava.redirectUri);
  }

  private requireEnabled() {
    if (!this.enabled) throw new HttpishError(503, "Strava connection is not configured");
  }

  private encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key!, iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
  }

  private decrypt(value: string): string {
    const bytes = Buffer.from(value, "base64");
    const decipher = createDecipheriv("aes-256-gcm", this.key!, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
  }

  private async json(url: string, init: RequestInit): Promise<any> {
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(12_000) });
    } catch {
      throw new HttpishError(502, "Strava is unreachable. Try again shortly");
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new HttpishError(response.status === 401 ? 401 : 502, `Strava request failed (${response.status})`);
    return body;
  }

  async status(wallet: string) {
    return { available: this.enabled, connected: this.enabled && await this.connections.existsBy({ wallet }) };
  }

  async begin(wallet: string) {
    this.requireEnabled();
    const state = randomBytes(24).toString("hex");
    await this.states.save(this.states.create({ state, wallet, expiresAt: Date.now() + 10 * 60_000 }));
    const params = new URLSearchParams({
      client_id: config.strava.clientId,
      redirect_uri: config.strava.redirectUri,
      response_type: "code",
      approval_prompt: "auto",
      scope: "activity:read",
      state,
    });
    return { url: `https://www.strava.com/oauth/authorize?${params}` };
  }

  async callback(code: string, state: string, scope: string) {
    this.requireEnabled();
    const saved = await this.states.findOneBy({ state });
    if (!saved || saved.expiresAt < Date.now()) throw new HttpishError(400, "Strava connection expired. Start again");
    await this.states.delete({ state });
    if (!scope.split(",").includes("activity:read")) throw new HttpishError(400, "Strava activity access is required");
    const token = await this.json("https://www.strava.com/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: config.strava.clientId, client_secret: config.strava.clientSecret, code, grant_type: "authorization_code" }),
    });
    if (!token.athlete?.id || !token.access_token || !token.refresh_token || !token.expires_at)
      throw new HttpishError(502, "Strava did not return a complete connection");
    await this.connections.save(this.connections.create({
      wallet: saved.wallet,
      athleteId: String(token.athlete.id),
      accessToken: this.encrypt(String(token.access_token)),
      refreshToken: this.encrypt(String(token.refresh_token)),
      expiresAt: Number(token.expires_at) * 1000,
      connectedAt: Date.now(),
    }));
    const url = new URL(config.strava.webReturnUrl);
    url.searchParams.set("strava", "connected");
    return { url: url.toString() };
  }

  async disconnect(wallet: string) {
    await this.connections.delete({ wallet });
    return { connected: false };
  }

  private async token(connection: StravaConnectionEntity): Promise<string> {
    if (connection.expiresAt > Date.now() + 60_000) return this.decrypt(connection.accessToken);
    const refreshed = await this.json("https://www.strava.com/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: config.strava.clientId, client_secret: config.strava.clientSecret, refresh_token: this.decrypt(connection.refreshToken), grant_type: "refresh_token" }),
    });
    if (!refreshed.access_token || !refreshed.refresh_token || !refreshed.expires_at)
      throw new HttpishError(502, "Strava did not refresh the connection");
    connection.accessToken = this.encrypt(String(refreshed.access_token));
    connection.refreshToken = this.encrypt(String(refreshed.refresh_token));
    connection.expiresAt = Number(refreshed.expires_at) * 1000;
    await this.connections.save(connection);
    return String(refreshed.access_token);
  }

  async hasConnection(wallet: string) {
    return this.enabled && await this.connections.existsBy({ wallet });
  }

  async syncMarket(marketId: string, wallet: string) {
    this.requireEnabled();
    const market = await this.engine.markets.findOneBy({ id: marketId });
    if (!market || market.templateId !== TemplateId.COMMITMENT || market.evidenceSource !== "strava")
      throw new HttpishError(404, "Strava commitment not found");
    if (market.creator !== wallet) throw new HttpishError(403, "Only the creator can sync Strava progress");
    if (["finalized", "voided", "expired"].includes(market.status) || (market.status === "result_proposed" && market.reviewStatus !== "disputed"))
      throw new HttpishError(409, "This commitment is already resolved");
    const connection = await this.connections.findOneBy({ wallet });
    if (!connection) throw new HttpishError(409, "Connect Strava to refresh this commitment");
    const bearer = await this.token(connection);
    const activities: StravaActivity[] = [];
    const after = Math.floor(market.createdAt / 1000);
    const before = Math.min(Math.ceil(market.closeAt / 1000), Math.ceil(Date.now() / 1000));
    for (let page = 1; page <= 6; page++) {
      const params = new URLSearchParams({ after: String(after), before: String(before), page: String(page), per_page: "200" });
      const rows = await this.json(`https://www.strava.com/api/v3/athlete/activities?${params}`, { headers: { authorization: `Bearer ${bearer}` } });
      if (!Array.isArray(rows)) throw new HttpishError(502, "Strava returned an invalid activity list");
      activities.push(...rows);
      if (rows.length < 200) break;
      if (page === 6) throw new HttpishError(409, "Too many Strava activities to verify in this period");
    }
    const ids = new Set<number>();
    const runs = activities.filter((activity) => {
      const started = Date.parse(activity.start_date ?? "");
      const type = activity.sport_type ?? activity.type;
      if (!Number.isSafeInteger(activity.id) || ids.has(activity.id) || activity.manual || !["Run", "TrailRun"].includes(type ?? "") || !Number.isFinite(started) || started < market.createdAt || started > market.closeAt) return false;
      ids.add(activity.id);
      return true;
    });
    const distanceKm = Math.round(runs.reduce((sum, activity) => sum + Math.max(0, Number(activity.distance) || 0), 0) / 10) / 100;
    const value = market.unit?.toLowerCase() === "runs" ? runs.length : distanceKm;
    const note = `Strava activity sync: ${runs.length} recorded runs and ${distanceKm} kilometers between market creation and the deadline. Manual activities are excluded. Activity ID digest: ${createHash("sha256").update(runs.map((a) => a.id).sort().join(",")).digest("hex").slice(0, 16)}.`;
    return this.engine.withLock(async () => {
      const current = await this.engine.markets.findOneByOrFail({ id: marketId });
      if (["finalized", "voided", "expired"].includes(current.status) || (current.status === "result_proposed" && current.reviewStatus !== "disputed")) throw new HttpishError(409, "This commitment is already resolved");
      const id = `strava:${marketId}`;
      const proof = this.proofs.create({ id, marketId, wallet, value, note, evidenceUrl: null, source: "strava", createdAt: Date.now() });
      await this.proofs.save(proof);
      current.progress = value;
      current.evidenceSyncedAt = proof.createdAt;
      current.stravaEvidence = {
        athleteId: connection.athleteId,
        activities: runs.map((activity) => ({ id: activity.id, startDate: activity.start_date!, distanceMeters: Number(activity.distance) || 0 })),
      };
      await this.engine.markets.save(current);
      this.events.emit({ type: "market", marketId });
      return proof;
    });
  }

  verifyWebhook(mode: string, challenge: string, token: string) {
    if (!config.strava.webhookVerifyToken || mode !== "subscribe" || token !== config.strava.webhookVerifyToken || !challenge)
      throw new HttpishError(403, "Invalid Strava webhook verification");
    return { "hub.challenge": challenge };
  }

  webhook(event: { object_type?: string; aspect_type?: string; owner_id?: number; subscription_id?: number }) {
    if (!this.enabled || !config.strava.subscriptionId || String(event.subscription_id) !== config.strava.subscriptionId) return { ok: true };
    if (!Number.isSafeInteger(event.owner_id) || !["activity", "athlete"].includes(event.object_type ?? "")) return { ok: true };
    const athleteId = String(event.owner_id);
    const last = this.recentEvents.get(athleteId) ?? 0;
    if (Date.now() - last < 30_000) return { ok: true };
    this.recentEvents.set(athleteId, Date.now());
    setImmediate(() => void this.syncAthlete(athleteId).catch((error) => this.logger.warn(`Strava sync failed: ${(error as Error).message}`)));
    return { ok: true };
  }

  private async syncAthlete(athleteId: string) {
    const connections = await this.connections.findBy({ athleteId });
    for (const connection of connections) {
      const markets = await this.engine.markets.find({ where: { creator: connection.wallet, evidenceSource: "strava" } });
      for (const market of markets.filter((m) => ["proposed", "open", "closed"].includes(m.status)))
        await this.syncMarket(market.id, connection.wallet);
    }
  }
}
