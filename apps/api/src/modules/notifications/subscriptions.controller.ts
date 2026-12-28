import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Post,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import type {
  PushSubscriptionsResponse,
  PushDeviceView,
} from "@d-chat/contracts";
import type { Prisma, PushSubscription } from "@prisma/client";
import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { PrismaService } from "../../database/prisma.service";
import { configuration, endpointOf, parseDevice } from "./push-policy";

function view(
  row: Pick<PushSubscription, "id" | "expiresAt" | "createdAt" | "updatedAt">,
): PushDeviceView {
  return {
    id: row.id,
    expirationTime: row.expiresAt?.getTime() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function invalid(): never {
  throw new BadRequestException({
    code: "INVALID_PUSH_SUBSCRIPTION",
    message: "Invalid subscription",
  });
}

const hash = (endpoint: string) =>
  createHash("sha256").update(endpoint).digest("hex");

async function lock(
  tx: Prisma.TransactionClient,
  actor: AuthPrincipal,
  digest: string,
) {
  // Consistent owner -> endpoint order serializes the quota and cross-tenant races.
  await tx.$queryRaw`SELECT id FROM "User" WHERE "tenantId"=${actor.tenantId}::uuid
    AND id=${actor.userId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${digest},0))`;
}

async function audit(
  tx: Prisma.TransactionClient,
  actor: AuthPrincipal,
  id: string,
  change: "registered" | "removed",
) {
  await tx.auditLog.create({
    data: {
      tenantId: actor.tenantId,
      actorId: actor.userId,
      action: "notification.push_subscription." + change,
      resourceType: "push_subscription",
      resourceId: id,
      metadata: { correlationId: randomUUID() },
    },
  });
}

@AtomicAudit()
@Controller("notifications/subscriptions")
export class SubscriptionsController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  async list(
    @CurrentUser() actor: AuthPrincipal,
  ): Promise<PushSubscriptionsResponse> {
    const rows = await this.db.pushSubscription.findMany({
      where: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { id: true, expiresAt: true, createdAt: true, updatedAt: true },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    return {
      webPush: configuration(process.env),
      subscriptions: rows.map(view),
    };
  }

  @Post()
  async register(@CurrentUser() actor: AuthPrincipal, @Body() input: unknown) {
    let sub;
    try {
      sub = parseDevice(input);
    } catch {
      return invalid();
    }
    if (!configuration(process.env).configured)
      throw new ServiceUnavailableException("Push unavailable");
    const { tenantId, userId } = actor;
    const endpointHash = hash(sub.endpoint);
    const data = {
      ...sub.keys,
      expiresAt: sub.expirationTime ? new Date(sub.expirationTime) : null,
    };
    return this.db.$transaction(async (tx) => {
      await lock(tx, actor, endpointHash);
      const old = await tx.pushSubscription.findUnique({
        where: { endpointHash },
      });
      if (old && (old.tenantId !== tenantId || old.userId !== userId))
        throw new ConflictException({
          code: "PUSH_SUBSCRIPTION_ALREADY_REGISTERED",
          message: "Subscription unavailable",
        });
      const now = new Date();
      if (data.expiresAt && data.expiresAt <= now) return invalid();
      if (
        old &&
        old.auth === data.auth &&
        old.p256dh === data.p256dh &&
        old.expiresAt?.getTime() === data.expiresAt?.getTime()
      )
        return { subscription: view(old) };
      if (
        (!old || (old.expiresAt && old.expiresAt <= now)) &&
        (await tx.pushSubscription.count({
          where: {
            tenantId,
            userId,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
        })) >= 20
      )
        throw new ConflictException({
          code: "PUSH_SUBSCRIPTION_LIMIT",
          message: "Device limit reached",
        });
      const row = old
        ? await tx.pushSubscription.update({
            where: { id: old.id, tenantId, userId },
            data,
          })
        : await tx.pushSubscription.create({
            data: {
              tenantId,
              userId,
              endpointHash,
              endpoint: sub.endpoint,
              ...data,
            },
          });
      await audit(tx, actor, row.id, "registered");
      return { subscription: view(row) };
    });
  }

  @Delete()
  async remove(@CurrentUser() actor: AuthPrincipal, @Body() input: unknown) {
    if (
      !input ||
      typeof input !== "object" ||
      !("endpoint" in input) ||
      Object.keys(input).length !== 1
    )
      return invalid();
    let endpointHash: string;
    try {
      endpointHash = hash(endpointOf(input.endpoint));
    } catch {
      return invalid();
    }
    const { tenantId, userId } = actor;
    return this.db.$transaction(async (tx) => {
      await lock(tx, actor, endpointHash);
      const row = await tx.pushSubscription.findFirst({
        where: { tenantId, userId, endpointHash },
        select: { id: true },
      });
      if (!row) return { removed: false };
      const { count } = await tx.pushSubscription.deleteMany({
        where: { id: row.id, tenantId, userId },
      });
      if (count) await audit(tx, actor, row.id, "removed");
      return { removed: !!count };
    });
  }
}
