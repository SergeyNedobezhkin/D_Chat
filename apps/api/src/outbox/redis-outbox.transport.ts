import type {
  DomainEventType,
  TypedDomainEvent,
} from "@d-chat/contracts";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { RedisService } from "../redis/redis.service";
import {
  OUTBOX_REDIS_CHANNEL,
  OUTBOX_REDIS_STREAM,
} from "./outbox.constants";
import type { OutboxTransport } from "./outbox.transport";

@Injectable()
export class RedisOutboxTransport implements OutboxTransport {
  private readonly streamMaxLength: number;

  constructor(
    private readonly redis: RedisService,
    config: ConfigService,
  ) {
    this.streamMaxLength = config.getOrThrow<number>(
      "OUTBOX_STREAM_MAX_LENGTH",
    );
  }

  async publish(
    event: TypedDomainEvent<DomainEventType>,
  ): Promise<void> {
    await this.redis.appendStream(
      OUTBOX_REDIS_STREAM,
      event.id,
      event,
      this.streamMaxLength,
    );
    // Kept for existing low-latency consumers. The stream is the durable source
    // and every consumer must deduplicate by event.id.
    await this.redis.publish(OUTBOX_REDIS_CHANNEL, event);
  }
}
