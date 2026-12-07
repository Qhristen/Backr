/** Telegram updates and group links for commitment markets. */
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Bot, type Context, InlineKeyboard, webhookCallback } from "grammy";
import { In, type Repository } from "typeorm";
import { displayPrices, formatShares, formatUsdc } from "@backr/shared";
import { config } from "./config.js";
import { EngineService } from "./engine.service.js";
import { type MarketEntity, TelegramChatEntity } from "./entities.js";
import { type DomainEvent, EventsService } from "./events.service.js";
import { GroupsService } from "./groups.service.js";

export const WELCOME = `Welcome to Backr.
Create a measurable commitment and trade YES or NO with test USDC.

/markets shows open commitments
/wallet connects your devnet wallet
/portfolio shows your positions
/join opens your group table`;

@Injectable()
export class BotService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger("Bot");
  private readonly lastPost = new Map<string, number>();
  bot: Bot | null = null;

  constructor(
    @InjectRepository(TelegramChatEntity) private readonly chats: Repository<TelegramChatEntity>,
    private readonly engine: EngineService,
    private readonly events: EventsService,
    private readonly groups: GroupsService,
  ) {}

  async onApplicationBootstrap() {
    if (!config.telegram.token) {
      this.log.log("TELEGRAM_BOT_TOKEN not set; bot disabled");
      return;
    }
    const bot = new Bot(config.telegram.token);
    this.bot = bot;
    this.register(bot);
    this.events.domain.subscribe((event) => void this.onDomain(event).catch((error) => this.log.warn(`Post failed: ${error.message}`)));
    await bot.api.setMyCommands([
      { command: "markets", description: "Open commitments" },
      { command: "wallet", description: "Wallet and test USDC balance" },
      { command: "portfolio", description: "Your positions" },
      { command: "leaderboard", description: "Group table" },
      { command: "join", description: "Join this group's table" },
    ]).catch((error) => this.log.warn(`setMyCommands: ${error.message}`));
    if (!config.telegram.botUsername) {
      const me = await bot.api.getMe();
      config.telegram.botUsername = me.username ?? null;
    }
    if (config.telegram.mode === "polling") {
      void bot.start({ drop_pending_updates: true, onStart: () => this.log.log(`@${config.telegram.botUsername} polling`) });
    } else this.log.log(`@${config.telegram.botUsername} webhook at /api/telegram/webhook`);
  }

  async onModuleDestroy() {
    if (this.bot && config.telegram.mode === "polling") await this.bot.stop().catch(() => undefined);
  }

  webhookHandler() {
    return this.bot ? webhookCallback(this.bot, "express", { secretToken: config.telegram.webhookSecret || undefined }) : null;
  }

  private webUrl(path: string): string | null {
    const base = config.telegram.webAppUrl ?? config.publicUrl;
    return base ? `${base.replace(/\/$/, "")}/#${path}` : null;
  }

  private async marketLink(marketId: string | null, chatId: string | null, side?: "YES" | "NO"): Promise<string | null> {
    const code = await this.groups.linkCode(marketId, chatId);
    const { botUsername, miniAppShortName } = config.telegram;
    const suffix = side ? `_${side === "YES" ? "y" : "n"}` : "";
    if (botUsername && miniAppShortName) return `https://t.me/${botUsername}/${miniAppShortName}?startapp=l_${code}${suffix}`;
    return this.webUrl(`/l/${code}${side ? `?side=${side}` : ""}`);
  }

  private async appLink(chatId: string | null): Promise<string | null> {
    if (chatId) return this.marketLink(null, chatId);
    const { botUsername, miniAppShortName } = config.telegram;
    return botUsername && miniAppShortName ? `https://t.me/${botUsername}/${miniAppShortName}` : this.webUrl("/");
  }

  private async marketKeyboard(market: MarketEntity, chatId: string | null) {
    const yes = await this.marketLink(market.id, chatId, "YES");
    const no = await this.marketLink(market.id, chatId, "NO");
    const open = await this.marketLink(market.id, chatId);
    if (!yes || !no || !open) return undefined;
    return new InlineKeyboard().url("Buy YES", yes).url("Buy NO", no).row().url("Open market", open);
  }

  private marketPost(market: MarketEntity): string {
    const prices = displayPrices(market);
    return [
      `Commitment · ${market.category ?? "Other"}`,
      market.question,
      `YES ${prices.yes}¢ · NO ${prices.no}¢`,
      `Deadline: ${new Date(market.closeAt).toLocaleString()}`,
      `Creator: ${market.creator?.slice(0, 6)}...`,
    ].join("\n");
  }

  private async targetChats() {
    return (await this.chats.findBy({ active: true })).filter((chat) => chat.type !== "private");
  }

  private throttled(key: string, ms: number): boolean {
    const now = Date.now();
    if ((this.lastPost.get(key) ?? 0) + ms > now) return true;
    this.lastPost.set(key, now);
    return false;
  }

  private async refreshPosts(market: MarketEntity) {
    if (!this.bot) return;
    for (const [chatId, messageId] of Object.entries(market.telegram)) {
      await this.bot.api.editMessageText(chatId, messageId, this.marketPost(market), { reply_markup: await this.marketKeyboard(market, chatId) }).catch(() => undefined);
    }
  }

  private register(bot: Bot) {
    bot.use(async (ctx, next) => {
      if (ctx.chat && ctx.chat.type !== "private" && ctx.from && !ctx.from.is_bot)
        await this.groups.joinByTelegram(String(ctx.chat.id), String(ctx.from.id)).catch(() => undefined);
      await next();
    });

    bot.command("start", async (ctx) => {
      await this.rememberChat(ctx);
      const keyboard = new InlineKeyboard();
      const app = await this.appLink(ctx.chat.type === "private" ? null : String(ctx.chat.id));
      if (ctx.chat.type === "private" && config.telegram.webAppUrl) keyboard.webApp("Open Backr", config.telegram.webAppUrl);
      else if (app) keyboard.url("Open Backr", app);
      await ctx.reply(WELCOME, { reply_markup: keyboard });
    });
    bot.command("help", (ctx) => ctx.reply(WELCOME));

    bot.command("markets", async (ctx) => {
      const markets = await this.engine.markets.find({ where: { status: In(["proposed", "open"]) }, order: { createdAt: "DESC" }, take: 6 });
      if (!markets.length) return void (await ctx.reply("No open commitments. Create one in the app."));
      const chatId = ctx.chat.type === "private" ? null : String(ctx.chat.id);
      for (const market of markets) await ctx.reply(this.marketPost(market), { reply_markup: await this.marketKeyboard(market, chatId) });
    });

    bot.command("wallet", async (ctx) => {
      const wallet = ctx.from ? await this.engine.wallets.findOneBy({ telegramId: String(ctx.from.id) }) : null;
      const keyboard = new InlineKeyboard();
      const app = await this.appLink(ctx.chat.type === "private" ? null : String(ctx.chat.id));
      if (ctx.chat.type === "private" && config.telegram.webAppUrl) keyboard.webApp("Open wallet", `${config.telegram.webAppUrl}#/wallet`);
      else if (app) keyboard.url("Open Backr", app);
      if (!wallet) return void (await ctx.reply("No wallet linked yet. Open Backr to create a devnet wallet.", { reply_markup: keyboard }));
      await ctx.reply(`${wallet.wallet.slice(0, 6)}...${wallet.wallet.slice(-4)}\nBalance: ${formatUsdc(wallet.balance)} test USDC`, { reply_markup: keyboard });
    });

    bot.command("portfolio", async (ctx) => {
      const wallet = ctx.from ? await this.engine.wallets.findOneBy({ telegramId: String(ctx.from.id) }) : null;
      if (!wallet) return void (await ctx.reply("Link a wallet first with /wallet."));
      const positions = await this.engine.positions.findBy({ wallet: wallet.wallet });
      const markets = await this.engine.markets.findBy({ id: In(positions.map((position) => position.marketId)) });
      const rows = positions.map((position) => this.engine.positionDto(position, markets.find((market) => market.id === position.marketId))).filter((position) => position.yesQty + position.noQty > 0 || position.pnl !== 0);
      if (!rows.length) return void (await ctx.reply("No positions yet."));
      const text = rows.slice(0, 10).map((row) => `${row.question}\nYES ${formatShares(row.yesQty)} · NO ${formatShares(row.noQty)} · P&L ${formatUsdc(row.pnl)}`).join("\n\n");
      await ctx.reply(text);
    });

    bot.command("leaderboard", async (ctx) => {
      if (ctx.chat.type === "private") return void (await ctx.reply("Use /leaderboard in a group to see its table."));
      await this.rememberChat(ctx);
      await ctx.reply(await this.groups.leaderboardText(String(ctx.chat.id)));
    });

    bot.command("join", async (ctx) => {
      if (ctx.chat.type === "private") return void (await ctx.reply("Use /join in a group chat."));
      await this.rememberChat(ctx);
      const chatId = String(ctx.chat.id);
      const joined = ctx.from ? await this.groups.joinByTelegram(chatId, String(ctx.from.id)) : null;
      if (joined) return void (await ctx.reply(joined.added ? `${joined.name} joined the group table.` : `${joined.name} is already on the group table.`));
      const app = await this.appLink(chatId);
      const keyboard = new InlineKeyboard();
      if (app) keyboard.url("Open Backr to join", app);
      await ctx.reply("Open Backr from this chat to link a wallet and join the group table.", { reply_markup: keyboard });
    });

    bot.on("my_chat_member", async (ctx) => {
      const status = ctx.myChatMember.new_chat_member.status;
      if (status === "member" || status === "administrator") {
        await this.rememberChat(ctx);
        await ctx.reply(WELCOME);
      } else if (status === "left" || status === "kicked") await this.chats.update({ chatId: String(ctx.chat.id) }, { active: false });
    });
    bot.catch((error) => this.log.warn(`Bot error: ${error.message}`));
  }

  private async rememberChat(ctx: Context) {
    if (!ctx.chat) return;
    const chatId = String(ctx.chat.id);
    const title = "title" in ctx.chat ? (ctx.chat.title ?? null) : null;
    const existing = await this.chats.findOneBy({ chatId });
    if (existing) {
      if (!existing.active) await this.chats.update({ chatId }, { active: true });
      return;
    }
    await this.chats.save(this.chats.create({ chatId, title, type: ctx.chat.type, active: true, createdAt: Date.now() }));
  }

  private async onDomain(event: DomainEvent) {
    if (!this.bot) return;
    const api = this.bot.api;
    if (event.type === "market_new") {
      const market = await this.engine.markets.findOneBy({ id: event.marketId });
      if (!market || (market.status !== "proposed" && market.status !== "open")) return;
      const sent = { ...market.telegram };
      for (const chat of await this.targetChats()) {
        const message = await api.sendMessage(chat.chatId, this.marketPost(market), { reply_markup: await this.marketKeyboard(market, chat.chatId) });
        sent[chat.chatId] = message.message_id;
      }
      await this.engine.markets.update({ id: market.id }, { telegram: sent });
      return;
    }
    if (event.type === "agent_note") {
      for (const chat of await this.targetChats()) {
        if (!this.throttled(`${chat.chatId}:agent:${event.wallet}`, 90_000)) await api.sendMessage(chat.chatId, `${event.name}: ${event.text}`);
      }
      return;
    }
    if (event.type === "nudge") {
      const market = await this.engine.markets.findOneBy({ id: event.marketId });
      if (!market) return;
      for (const chat of await this.targetChats()) await api.sendMessage(chat.chatId, `${event.text}\n${market.question}`, { reply_markup: await this.marketKeyboard(market, chat.chatId) });
      return;
    }
    if (event.type === "order") return;
    const market = await this.engine.markets.findOneBy({ id: event.marketId });
    if (!market) return;
    await this.refreshPosts(market);
    const text = event.type === "round_settled"
      ? event.status === "cleared" && event.volume > 0 ? `Round ${event.round + 1} cleared at ${event.price}¢. ${formatShares(event.volume)} shares matched.\n${market.question}` : null
      : event.type === "market_closed" ? `Trading closed: ${market.question}\n${event.reason}`
      : event.type === "result_proposed" ? `Result proposed: ${event.outcome}. ${event.reason}\n${market.question}`
      : event.type === "finalized" ? `Final result: ${event.outcome}. ${market.question}`
      : event.type === "market_voided" ? `Market voided: ${market.question}\n${event.reason}` : null;
    if (!text) return;
    for (const chat of await this.targetChats()) {
      if (event.type === "round_settled" && this.throttled(`${chat.chatId}:round:${market.id}`, 120_000)) continue;
      await api.sendMessage(chat.chatId, text);
    }
  }
}
