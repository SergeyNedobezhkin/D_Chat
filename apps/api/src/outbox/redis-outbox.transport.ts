import type {
  DomainEventType,
  TypedDomainEvent,
} from "@d-chat/contracts";
import { Injectable } from "@nestjs/common";

import { RedisService } from "../redis/redis.service";
import { OUTBOX_REDIS_CHANNEL } from "./outbox.constants";
import type { OutboxTransport } from "./outbox.transport";

@Injectable()
export class RedisOutboxTransport implements OutboxTransport {
  constructor(private readonly redis: RedisService) {}

  async publish(
    event: TypedDomainEvent<DomainEventType>,
  ): Promise<void> {
    await this.redis.publish(OUTBOX_REDIS_CHANNEL, event);
  }
}
