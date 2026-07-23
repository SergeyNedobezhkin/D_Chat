import { Module } from "@nestjs/common";

import { OUTBOX_TRANSPORT } from "./outbox.constants";
import { OutboxRelayService } from "./outbox-relay.service";
import { OutboxService } from "./outbox.service";
import { RedisOutboxTransport } from "./redis-outbox.transport";

@Module({
  providers: [
    OutboxService,
    OutboxRelayService,
    RedisOutboxTransport,
    {
      provide: OUTBOX_TRANSPORT,
      useExisting: RedisOutboxTransport,
    },
  ],
  exports: [OutboxService],
})
export class OutboxModule {}
