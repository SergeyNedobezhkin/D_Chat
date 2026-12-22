import type { AdminOverview, AdminOverviewResponse } from "@d-chat/contracts";
import { BadRequestException, Controller, Get, InternalServerErrorException, Req } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyRequest } from "fastify";

import { adminAuditOrder } from "./audit/audit.service";
import type { AuthPrincipal } from "./common/auth-principal";
import { CurrentUser } from "./common/decorators/current-user.decorator";
import { Roles } from "./common/decorators/roles.decorator";
import { PrismaService } from "./database/prisma.service";
import { readFlags } from "./feature-flags/policy";

export async function readOverview(
  db: PrismaService, config: ConfigService, tenantId: string, now: Date,
): Promise<AdminOverview> {
  const [users, chatsTotal, invitesPending, reportsOpen, messages24h, { flags }, audit] = await Promise.all([
    db.user.groupBy({ by: ["status"], where: { tenantId }, _count: { _all: true } }),
    db.chat.count({ where: { tenantId } }),
    db.invitation.count({ where: { tenantId, status: "PENDING", expiresAt: { gt: now } } }),
    db.messageReport.count({ where: { tenantId, status: { in: ["open", "reviewing"] } } }),
    db.message.count({ where: { tenantId, createdAt: { gte: new Date(now.getTime() - 86_400_000) } } }),
    readFlags(db, config, tenantId),
    db.auditLog.findMany({
      where: { tenantId }, take: 6, orderBy: adminAuditOrder,
      select: { id: true, action: true, occurredAt: true, actor: { select: { displayName: true } } },
    }),
  ]);
  const totals = new Map(users.map(row => [row.status, row._count._all]));
  const counts = {
    usersActive: totals.get("ACTIVE") ?? 0,
    usersInvited: totals.get("INVITED") ?? 0,
    usersSuspended: totals.get("SUSPENDED") ?? 0,
    usersRevoked: totals.get("REVOKED") ?? 0,
    chatsTotal, invitesPending, reportsOpen, messages24h,
  };
  if (Object.values(counts).some(n => !Number.isSafeInteger(n) || n < 0)) {
    throw new InternalServerErrorException();
  }
  return {
    generatedAt: now.toISOString(), counts, featureFlags: flags,
    recentAudit: audit.map(({ id, action, actor, occurredAt }) => ({
      id, action, actorName: actor?.displayName ?? null, occurredAt: occurredAt.toISOString(),
    })),
  };
}

@Roles("OWNER", "ADMIN")
@Controller("admin/overview")
export class AdminOverviewController {
  constructor(private readonly db: PrismaService, private readonly config: ConfigService) {}

  @Get()
  async get(@CurrentUser() user: AuthPrincipal, @Req() request: FastifyRequest): Promise<AdminOverviewResponse> {
    if (request.url.includes("?") || request.headers["transfer-encoding"] ||
        Number(request.headers["content-length"] ?? 0) !== 0 || request.body !== undefined) {
      throw new BadRequestException("Unexpected overview parameters");
    }
    try {
      return { overview: await readOverview(this.db, this.config, user.tenantId, new Date()) };
    } catch {
      throw new InternalServerErrorException();
    }
  }
}
