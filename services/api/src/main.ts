import "reflect-metadata";
import { existsSync } from "node:fs";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";
import { BotService } from "./bot.service.js";
import { config } from "./config.js";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ["log", "warn", "error"] });
  app.enableCors();
  app.enableShutdownHooks();

  // Telegram webhook (TELEGRAM_MODE=webhook): POST /api/telegram/webhook
  const bot = app.get(BotService);
  app.use("/api/telegram/webhook", (req: any, res: any, next: any) => {
    const handler = bot.webhookHandler();
    if (!handler || req.method !== "POST") return next();
    return handler(req, res);
  });

  // One deployable: serve the built web app / Mini App (apps/web/dist) from the same origin.
  if (existsSync(config.webDist)) {
    app.useStaticAssets(config.webDist, { index: "index.html" });
    Logger.log(`serving web app from ${config.webDist}`, "Bootstrap");
  }

  await app.listen(config.port, config.host);
  Logger.log(`Backr API on http://localhost:${config.port}/api (chain: ${config.chainMode})`, "Bootstrap");
}

void bootstrap();
