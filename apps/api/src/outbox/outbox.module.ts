import { Module } from "@nestjs/common";

import { OUTBOX_TRANSPORT } from "./outbox.constants";
import { OutboxAdminController } from "./outbox-admin.controller";
import { OutboxRelayService } from "./outbox-relay.service";
import { OutboxService } from "./outbox.service";
import { RedisOutboxTransport } from "./redis-outbox.transport";

@Module({
  controllers: [OutboxAdminController],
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
