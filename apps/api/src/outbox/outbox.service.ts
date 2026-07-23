import type {
  DomainEventType,
  TypedDomainEvent,
} from "@d-chat/contracts";
import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

@Injectable()
export class OutboxService {
  async append<TType extends DomainEventType>(
    transaction: Prisma.TransactionClient,
    event: TypedDomainEvent<TType>,
  ): Promise<void> {
    const payload = JSON.parse(
      JSON.stringify(event),
    ) as Prisma.InputJsonValue;
    await transaction.outboxEvent.create({
      data: {
        id: event.id,
        tenantId: event.tenantId,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        eventType: event.type,
        payload,
      },
    });
  }
}
