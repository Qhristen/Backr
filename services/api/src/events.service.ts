/** In-process event bus: SSE stream for clients + domain events for the Telegram bot. */
import { Injectable } from "@nestjs/common";
import { Subject } from "rxjs";
import type { StreamEvent } from "@backr/shared";

export type DomainEvent =
  | { type: "market_new"; marketId: string; marketNonce: number }
  | { type: "round_settled"; marketId: string; marketNonce: number; round: number; status: "cleared" | "voided"; price: number; volume: number; reason: string | null }
  | { type: "market_closed"; marketId: string; marketNonce: number; reason: string }
  | { type: "result_proposed"; marketId: string; marketNonce: number; outcome: "YES" | "NO"; reason: string }
  | { type: "finalized"; marketId: string; marketNonce: number; outcome: "YES" | "NO" }
  | { type: "market_voided"; marketId: string; marketNonce: number; reason: string }
  | { type: "order"; marketId: string; marketNonce: number; wallet: string; isAgent: boolean }
  | { type: "agent_note"; marketId: string | null; marketNonce: number | null; wallet: string; name: string; text: string }
  | { type: "nudge"; marketId: string; marketNonce: number; text: string };

@Injectable()
export class EventsService {
  readonly stream = new Subject<StreamEvent>();
  readonly domain = new Subject<DomainEvent>();

  emit(e: StreamEvent) {
    this.stream.next(e);
  }

  publish(e: DomainEvent) {
    this.domain.next(e);
  }
}
