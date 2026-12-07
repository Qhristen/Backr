import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AiService } from "./ai.service.js";
import { ApiController } from "./api.controller.js";
import { BotService } from "./bot.service.js";
import { ChainService } from "./chain.service.js";
import { CommitmentService } from "./commitment.service.js";
import { config } from "./config.js";
import { EngineService } from "./engine.service.js";
import { ENTITIES } from "./entities.js";
import { EventsService } from "./events.service.js";
import { GroupsService } from "./groups.service.js";
import { ResolverService } from "./resolver.service.js";
import { StravaService } from "./strava.service.js";

mkdirSync(dirname(config.dbPath), { recursive: true });

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: "better-sqlite3",
      database: config.dbPath,
      entities: ENTITIES,
      // Hackathon scope: schema is synced from the entities. Switch to migrations before any real data.
      synchronize: true,
      prepareDatabase: (db: any) => db.pragma("journal_mode = WAL"),
    }),
    TypeOrmModule.forFeature(ENTITIES),
  ],
  controllers: [ApiController],
  providers: [EventsService, AiService, ChainService, EngineService, StravaService, CommitmentService, GroupsService, BotService, ResolverService],
})
export class AppModule {}
