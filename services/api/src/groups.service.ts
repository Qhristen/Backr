/** Telegram group links, membership, and commitment market leaderboards. */
import { randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, IsNull, MoreThanOrEqual, type Repository } from "typeorm";
import { type GroupLeaderboardDto, type GroupStandingDto } from "@backr/shared";
import { EngineService } from "./engine.service.js";
import { CallEntity, GroupMemberEntity, LinkEntity, TelegramChatEntity } from "./entities.js";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

export function currentPeriod(now = Date.now()): { label: string; since: number } {
  return { label: "last 7 days", since: now - 7 * 86_400_000 };
}

const usd = (base: number) => `${base >= 0 ? "+" : "−"}${(Math.abs(base) / 1e6).toFixed(2)}`;
const record = (s: Pick<GroupStandingDto, "correct" | "calls">) => `${s.correct} for ${s.calls}`;

@Injectable()
export class GroupsService {
  constructor(
    @InjectRepository(LinkEntity) private readonly links: Repository<LinkEntity>,
    @InjectRepository(GroupMemberEntity) private readonly members: Repository<GroupMemberEntity>,
    @InjectRepository(CallEntity) private readonly calls: Repository<CallEntity>,
    @InjectRepository(TelegramChatEntity) private readonly chats: Repository<TelegramChatEntity>,
    private readonly engine: EngineService,
  ) {}

  // ------------------------------------------------------------------ links

  /** Short, stable code for (market, group). Fits Telegram's 64-char `startapp` limit. */
  async linkCode(marketId: string | null, chatId: string | null): Promise<string> {
    const existing = await this.links.findOneBy({ marketId: marketId ?? IsNull(), chatId: chatId ?? IsNull() });
    if (existing) return existing.code;
    const bytes = randomBytes(10);
    const code = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
    await this.links.save(this.links.create({ code, marketId, chatId, createdAt: Date.now() }));
    return code;
  }

  async resolveLink(code: string): Promise<{ link: LinkEntity; chat: TelegramChatEntity | null } | null> {
    const link = await this.links.findOneBy({ code });
    if (!link) return null;
    const chat = link.chatId ? await this.chats.findOneBy({ chatId: link.chatId }) : null;
    return { link, chat };
  }

  // ------------------------------------------------------------------ membership

  /** Returns true when the wallet was newly added. */
  async join(chatId: string, wallet: string, telegramId: string | null): Promise<boolean> {
    const id = `${chatId}:${wallet}`;
    if (await this.members.existsBy({ id })) return false;
    await this.members.save(this.members.create({ id, chatId, wallet, telegramId, joinedAt: Date.now() }));
    return true;
  }

  /** A Telegram user who already linked a wallet (Mini App) joins by talking in the group. */
  async joinByTelegram(chatId: string, telegramId: string): Promise<{ wallet: string; name: string; added: boolean } | null> {
    const w = await this.engine.wallets.findOneBy({ telegramId });
    if (!w) return null;
    const added = await this.join(chatId, w.wallet, telegramId);
    return { wallet: w.wallet, name: this.engine.displayName(w), added };
  }

  async memberWallets(chatId: string): Promise<string[]> {
    return (await this.members.findBy({ chatId })).map((m) => m.wallet);
  }

  // ------------------------------------------------------------------ standings

  private async standings(wallets: string[], since: number | null): Promise<GroupStandingDto[]> {
    if (!wallets.length) return [];
    const where = {
      wallet: In(wallets),
      isAgent: false,
      ...(since != null ? { settledAt: MoreThanOrEqual(since) } : {}),
    };
    const rows = await this.calls.findBy(where);
    const names = new Map((await this.engine.wallets.findBy({ wallet: In(wallets) })).map((w) => [w.wallet, this.engine.displayName(w)]));
    const agg = new Map<string, GroupStandingDto>();
    for (const c of rows) {
      const s = agg.get(c.wallet) ?? { wallet: c.wallet, name: names.get(c.wallet) ?? c.wallet.slice(0, 4), correct: 0, calls: 0, pnl: 0 };
      s.calls += 1;
      if (c.correct) s.correct += 1;
      s.pnl += c.pnl;
      agg.set(c.wallet, s);
    }
    return [...agg.values()].sort((a, b) => b.correct - a.correct || a.calls - b.calls || b.pnl - a.pnl);
  }

  async leaderboard(chatId: string): Promise<GroupLeaderboardDto> {
    const chat = await this.chats.findOneBy({ chatId });
    const wallets = await this.memberWallets(chatId);
    const p = currentPeriod();
    return {
      title: chat?.title ?? null,
      members: wallets.length,
      periodLabel: p.label,
      period: await this.standings(wallets, p.since),
      allTime: await this.standings(wallets, null),
    };
  }

  async leaderboardText(chatId: string): Promise<string> {
    const b = await this.leaderboard(chatId);
    const head = `${b.title ?? "This group"}: ${b.periodLabel}`;
    if (!b.members) return `${head}\nNo members yet. Open a Backr market from this chat or send /join.`;
    const rows = b.period.length ? b.period : b.allTime;
    if (!rows.length) return `${head}\n${b.members} member${b.members === 1 ? "" : "s"}, no settled predictions yet.`;
    const lines = rows.slice(0, 10).map((s, i) => `${i + 1}. ${s.name}: ${record(s)} · ${usd(s.pnl)} USDC`);
    return [`${head}${b.period.length ? "" : " (all time)"}`, ...lines, "", `${b.members} member${b.members === 1 ? "" : "s"} · /join to get on the board`].join("\n");
  }
}
