import {
  Injectable,
  Logger,
  type OnModuleInit,
  type OnModuleDestroy,
} from "@nestjs/common";
import type { PushDelivery } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../../database/prisma.service";
import { configuration, eligible, payload, retryDelay } from "./push-policy";
import { sendWebPush, type WebPushSendResult } from "./web-push";
import { PushTransport } from "./push-transport";

@Injectable()
export class PushWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private running?: Promise<void>;
  private readonly logger = new Logger(PushWorker.name);
  constructor(
    private readonly db: PrismaService,
    private readonly transport: PushTransport,
  ) {}

  onModuleInit() {
    const poll = () => {
      if (this.stopped) return;
      this.running = this.tick()
        .catch(() => this.logger.warn("Push processing failed"))
        .finally(() => {
          if (!this.stopped) this.timer = setTimeout(poll, 1000).unref();
        });
    };
    poll();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    // Do not wait on a stalled DB beyond the transport deadline. Outstanding
    // leases will be reclaimed even if the process has to stop immediately.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.running,
        new Promise((resolve) => {
          timer = setTimeout(resolve, 9000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async tick() {
    await this.cleanup();
    for (let i = 0; i < 8 && !this.stopped; i++)
      if (!(await this.expand())) break;
    if (this.stopped || !configuration(process.env).configured) return;
    const jobs = await this.claim();
    const results = await Promise.allSettled(
      jobs.map((job) => this.deliver(job)),
    );
    if (results.some((result) => result.status === "rejected"))
      this.logger.warn("Push lease pending recovery");
  }

  // The intent cursor and the corresponding page of jobs commit together.
  async expand() {
    return this.db.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<
        { tenantId: string; messageId: string; cursor: string | null }[]
      >`
        SELECT "tenantId","messageId",cursor FROM "PushIntent"
        WHERE NOT complete
        ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED`;
      if (!row) return false;
      const { tenantId, messageId, cursor } = row;
      const devices = await tx.$queryRaw<{ id: string; userId: string }[]>`
        SELECT s.id,s."userId" FROM "PushSubscription" s
        JOIN "Message" m ON m."tenantId"=s."tenantId" AND m.id=${messageId}::uuid
        JOIN "ChatMember" c ON c."tenantId"=s."tenantId" AND c."userId"=s."userId" AND c."chatId"=m."chatId"
        WHERE s."tenantId"=${tenantId}::uuid AND s."userId"<>m."senderId"
          AND s."createdAt"<=m."createdAt" AND c."joinedAt"<=m."createdAt"
          AND (s."expiresAt" IS NULL OR s."expiresAt">now()) AND m."deletedAt" IS NULL
          AND (${cursor}::uuid IS NULL OR s.id>${cursor}::uuid)
        ORDER BY s.id LIMIT 100 FOR KEY SHARE OF s`;
      if (devices.length)
        await tx.pushDelivery.createMany({
          data: devices.map((device) => ({
            tenantId,
            messageId,
            userId: device.userId,
            subscriptionId: device.id,
          })),
        });
      await tx.pushIntent.update({
        where: { tenantId_messageId: { tenantId, messageId } },
        data: { cursor: devices.at(-1)?.id, complete: devices.length < 100 },
      });
      return true;
    });
  }

  async claim() {
    return this.db.$queryRaw<PushDelivery[]>`
      WITH due AS (
        SELECT id FROM "PushDelivery" WHERE status='PENDING' AND "nextAt"<=now() AND attempts<5
        ORDER BY "nextAt" LIMIT 4 FOR UPDATE SKIP LOCKED
      )
      UPDATE "PushDelivery" d SET lease=${randomUUID()}::uuid, attempts=attempts+1,
        "nextAt"=now()+interval '30 seconds' FROM due WHERE d.id=due.id RETURNING d.*`;
  }

  private async target(job: PushDelivery) {
    const { tenantId, userId, subscriptionId, messageId } = job;
    const device = await this.db.pushSubscription.findFirst({
      where: {
        id: subscriptionId,
        tenantId,
        userId,
        user: { status: "ACTIVE", tenant: { status: "ACTIVE" } },
        deliveries: {
          some: {
            id: job.id,
            lease: job.lease,
            nextAt: { gt: new Date(Date.now() + 10000) },
            status: "PENDING",
          },
        },
      },
      include: {
        user: {
          select: {
            roles: true,
            status: true,
            email: true,
            displayName: true,
            globalNotificationPreference: true,
          },
        },
      },
    });
    if (!device || (device.expiresAt && device.expiresAt <= new Date()))
      return null;
    const prefs = device.user.globalNotificationPreference;
    if (prefs && (!prefs.pushEnabled || !prefs.messageNotifications))
      return null;
    const message = await this.db.message.findUnique({
      where: { tenantId_id: { tenantId, id: messageId } },
      include: { chat: { select: { scope: true, type: true } } },
    });
    if (!message || message.senderId === userId) return null;
    const chatId = message.chatId;
    const [member, local] = await Promise.all([
      this.db.chatMember.findUnique({
        where: { tenantId_chatId_userId: { tenantId, chatId, userId } },
      }),
      this.db.conversationNotificationPreference.findFirst({
        where: { tenantId, chatId, userId },
      }),
    ]);
    if (
      !member ||
      member.joinedAt > message.createdAt ||
      !eligible(message, device.user, member, local)
    )
      return null;
    return { device, notification: payload(message, prefs) };
  }

  async deliver(job: PushDelivery) {
    const target = await this.target(job);
    if (!target) return this.finish(job, null);
    const { device, notification } = target;
    let cancelled = false;
    const result = await sendWebPush(
      {
        endpoint: device.endpoint,
        expirationTime: device.expiresAt?.getTime() ?? null,
        keys: { auth: device.auth, p256dh: device.p256dh },
      },
      notification,
      process.env,
      {
        ttlSeconds: 3600,
        urgency: "normal",
        timeoutMs: 8000,
        fetchImpl: async (input) => {
          // Encryption is asynchronous. Recheck access, lease and preview immediately before I/O.
          const latest = await this.target(job);
          if (this.stopped) throw Error("Stopping");
          if (
            !latest ||
            latest.device.updatedAt.getTime() !== device.updatedAt.getTime() ||
            JSON.stringify(latest.notification) !== JSON.stringify(notification)
          ) {
            cancelled = true;
            throw Error("Cancelled");
          }
          return this.transport.post(input as Request);
        },
      },
    );
    return this.finish(job, cancelled ? null : result, device.updatedAt);
  }

  async finish(
    job: PushDelivery,
    result: WebPushSendResult | null,
    version?: Date,
  ) {
    if (!job.lease) return;
    const { id, tenantId, lease, attempts } = job;
    const retry = !!result?.retryable && attempts < 5;
    const status = !result
      ? "SKIPPED"
      : result.ok
        ? "SENT"
        : retry
          ? "PENDING"
          : "FAILED";
    const code = !result
      ? "ACCESS_CHANGED"
      : result.ok
        ? null
        : result.status
          ? "HTTP_" + result.status
          : "NETWORK";
    const nextAt = new Date(
      Date.now() + (retry ? retryDelay(attempts, result.retryAfter) : 0),
    );
    await this.db.$transaction(async (tx) => {
      const { count } = await tx.pushDelivery.updateMany({
        where: {
          id,
          tenantId,
          status: "PENDING",
          lease,
          attempts,
          nextAt: { gt: new Date() },
        },
        data: { status, code, nextAt, lease: null },
      });
      if (count && result?.expired && version)
        await tx.pushSubscription.deleteMany({
          where: {
            id: job.subscriptionId,
            userId: job.userId,
            tenantId,
            updatedAt: version,
          },
        });
    });
  }

  private async cleanup() {
    await this.db
      .$executeRaw`UPDATE "PushDelivery" SET status='FAILED',code='LEASE_EXPIRED',lease=NULL
      WHERE id IN (SELECT id FROM "PushDelivery" WHERE status='PENDING' AND attempts>=5
        AND "nextAt"<=now() LIMIT 100 FOR UPDATE SKIP LOCKED)`;
    await this.db.$executeRaw`DELETE FROM "PushSubscription" WHERE id IN (
      SELECT id FROM "PushSubscription" WHERE "expiresAt"<=now() LIMIT 50 FOR UPDATE SKIP LOCKED)`;
    await this.db
      .$executeRaw`DELETE FROM "PushIntent" WHERE ("tenantId","messageId") IN (
      SELECT "tenantId","messageId" FROM "PushIntent" i WHERE complete AND "createdAt"<now()-interval '7 days'
      AND NOT EXISTS (SELECT 1 FROM "PushDelivery" d WHERE d."tenantId"=i."tenantId"
        AND d."messageId"=i."messageId" AND d.status='PENDING')
      ORDER BY "createdAt" LIMIT 25 FOR UPDATE SKIP LOCKED)`;
  }
}
