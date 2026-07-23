import type {
  DomainEventType,
  TypedDomainEvent,
} from "@d-chat/contracts";
import {
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { PrismaService } from "../database/prisma.service";

@Injectable()
export class OutboxService {
  constructor(private readonly prisma: PrismaService) {}

  async assertCapacity(tenantId: string, maxBacklog: number): Promise<void> {
    const backlog = await this.prisma.outboxEvent.count({
      where: {
        tenantId,
        status: { in: ["PENDING", "FAILED"] },
      },
    });
    if (backlog >= maxBacklog) {
      throw new ServiceUnavailableException({
        code: "OUTBOX_BACKPRESSURE",
        message: "Event delivery backlog is at tenant capacity",
        retryable: true,
      });
    }
  }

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

  async retryFailed(tenantId: string, eventId: string): Promise<void> {
    const result = await this.prisma.outboxEvent.updateMany({
      where: {
        id: eventId,
        tenantId,
        status: "FAILED",
      },
      data: {
        status: "PENDING",
        attempts: 0,
        availableAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
    });
    if (result.count === 0) {
      throw new NotFoundException("Failed outbox event not found");
    }
  }
}
