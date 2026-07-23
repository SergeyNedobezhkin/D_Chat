import type {
  DomainEventType,
  TypedDomainEvent,
} from "@d-chat/contracts";
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { OutboxEvent } from "@prisma/client";
import { randomUUID } from "node:crypto";

import { PrismaService } from "../database/prisma.service";
import { OUTBOX_TRANSPORT } from "./outbox.constants";
import type { OutboxTransport } from "./outbox.transport";

@Injectable()
export class OutboxRelayService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(OutboxRelayService.name);
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly lockTimeoutSeconds: number;
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly publishTimeoutMs: number;
  private readonly maxInFlight: number;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(OUTBOX_TRANSPORT)
    private readonly transport: OutboxTransport,
  ) {
    this.pollIntervalMs = config.getOrThrow<number>(
      "OUTBOX_POLL_INTERVAL_MS",
    );
    this.batchSize = config.getOrThrow<number>("OUTBOX_BATCH_SIZE");
    this.lockTimeoutSeconds = config.getOrThrow<number>(
      "OUTBOX_LOCK_TIMEOUT_SECONDS",
    );
    this.maxAttempts = config.getOrThrow<number>("OUTBOX_MAX_ATTEMPTS");
    this.baseBackoffMs = config.getOrThrow<number>("OUTBOX_BASE_BACKOFF_MS");
    this.maxBackoffMs = config.getOrThrow<number>("OUTBOX_MAX_BACKOFF_MS");
    this.publishTimeoutMs = config.getOrThrow<number>(
      "OUTBOX_PUBLISH_TIMEOUT_MS",
    );
    this.maxInFlight = config.getOrThrow<number>("OUTBOX_MAX_IN_FLIGHT");
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      void this.poll();
    }, this.pollIntervalMs);
    this.timer.unref();
    void this.poll();
  }

  onApplicationShutdown(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
  }

  private async poll(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      const now = new Date();
      const staleLock = new Date(
        now.getTime() - this.lockTimeoutSeconds * 1000,
      );
      const candidates = await this.prisma.outboxEvent.findMany({
        where: {
          status: "PENDING",
          availableAt: { lte: now },
          OR: [{ lockedAt: null }, { lockedAt: { lt: staleLock } }],
        },
        orderBy: { createdAt: "asc" },
        take: this.batchSize,
        select: { id: true },
      });
      if (!candidates.length) {
        return;
      }

      const lockId = randomUUID();
      const ids = candidates.map(({ id }) => id);
      await this.prisma.outboxEvent.updateMany({
        where: {
          id: { in: ids },
          status: "PENDING",
          OR: [{ lockedAt: null }, { lockedAt: { lt: staleLock } }],
        },
        data: {
          lockedAt: now,
          lockedBy: lockId,
        },
      });
      const claimed = await this.prisma.outboxEvent.findMany({
        where: { lockedBy: lockId, status: "PENDING" },
        orderBy: { createdAt: "asc" },
      });

      await this.runWithConcurrency(claimed, (record) =>
        this.publishClaimed(record, lockId),
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown outbox error";
      this.logger.error(`Outbox poll failed: ${message}`);
    } finally {
      this.running = false;
    }
  }

  private async publishClaimed(
    record: OutboxEvent,
    lockId: string,
  ): Promise<void> {
    try {
      await this.withTimeout(
        this.transport.publish(
          record.payload as unknown as TypedDomainEvent<DomainEventType>,
        ),
      );
      await this.prisma.outboxEvent.updateMany({
        where: { id: record.id, lockedBy: lockId },
        data: {
          status: "PUBLISHED",
          publishedAt: new Date(),
          attempts: { increment: 1 },
          lockedAt: null,
          lockedBy: null,
          lastError: null,
        },
      });
    } catch (error) {
      const attempts = record.attempts + 1;
      const message =
        error instanceof Error ? error.message : "Unknown publish error";
      const exponential = Math.min(
        this.maxBackoffMs,
        this.baseBackoffMs * 2 ** Math.min(attempts - 1, 16),
      );
      const jitteredBackoffMs = Math.round(
        exponential * (0.75 + Math.random() * 0.5),
      );
      await this.prisma.outboxEvent.updateMany({
        where: { id: record.id, lockedBy: lockId },
        data: {
          status: attempts >= this.maxAttempts ? "FAILED" : "PENDING",
          attempts: { increment: 1 },
          availableAt: new Date(Date.now() + jitteredBackoffMs),
          lockedAt: null,
          lockedBy: null,
          lastError: message.slice(0, 4000),
        },
      });
      this.logger.error(
        `Failed to publish outbox event ${record.id}: ${message}`,
      );
    }
  }

  private async withTimeout(publish: Promise<void>): Promise<void> {
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        publish,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            reject(new Error("Outbox publish timed out"));
          }, this.publishTimeoutMs);
          timeout.unref();
        }),
      ]);
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }
  }

  private async runWithConcurrency(
    records: OutboxEvent[],
    handler: (record: OutboxEvent) => Promise<void>,
  ): Promise<void> {
    let nextIndex = 0;
    const worker = async (): Promise<void> => {
      while (nextIndex < records.length) {
        const record = records[nextIndex];
        nextIndex += 1;
        if (record) {
          await handler(record);
        }
      }
    };
    const workerCount = Math.min(this.maxInFlight, records.length);
    await Promise.all(
      Array.from({ length: workerCount }, () => worker()),
    );
  }
}
