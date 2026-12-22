import type {
  AdminAuditEntry,
  ListAdminAuditResponse,
} from "@d-chat/contracts";
import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import type { AuthPrincipal } from "../common/auth-principal";
import { PrismaService } from "../database/prisma.service";
import {
  decodeCursor,
  encodeCursor,
} from "../modules/chat/chat-cursor";
import type { ListAdminAuditQueryDto } from "./dto/list-admin-audit.dto";

export const adminAuditOrder: Prisma.AuditLogOrderByWithRelationInput[] = [
  { occurredAt: "desc" }, { id: "desc" },
];

export interface AuditRecord {
  principal: AuthPrincipal;
  action: string;
  resourceType: string;
  resourceId?: string;
  ipAddress?: string;
  userAgent?: string;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(input: AuditRecord): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          tenantId: input.principal.tenantId,
          actorId: input.principal.userId,
          action: input.action,
          resourceType: input.resourceType,
          resourceId: input.resourceId,
          ipAddress: input.ipAddress,
          userAgent: input.userAgent,
          metadata: this.json(input.metadata ?? {}),
        },
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown audit error";
      this.logger.error(`Could not persist audit record: ${message}`);
    }
  }

  async listAdmin(
    principal: AuthPrincipal,
    input: ListAdminAuditQueryDto,
  ): Promise<ListAdminAuditResponse> {
    const cursor = input.cursor
      ? decodeCursor(input.cursor, "audit")
      : undefined;
    const conditions: Prisma.AuditLogWhereInput[] = [
      { tenantId: principal.tenantId },
    ];
    if (input.action) conditions.push({ action: input.action });
    if (input.actorId) conditions.push({ actorId: input.actorId });
    if (cursor) {
      conditions.push({
        OR: [
          { occurredAt: { lt: cursor.at } },
          { occurredAt: cursor.at, id: { lt: cursor.id } },
        ],
      });
    }

    const rows = await this.prisma.auditLog.findMany({
      where: { AND: conditions },
      include: {
        actor: { select: { displayName: true, email: true } },
      },
      orderBy: adminAuditOrder,
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      entries: page.map((row) => this.toAdminEntry(row)),
      cursor:
        rows.length > input.limit && last
          ? encodeCursor("audit", last.occurredAt, last.id)
          : null,
    };
  }

  private toAdminEntry(
    row: Prisma.AuditLogGetPayload<{
      include: { actor: { select: { displayName: true; email: true } } };
    }>,
  ): AdminAuditEntry {
    return {
      id: row.id,
      action: row.action,
      entityType: row.resourceType,
      entityId: row.resourceId,
      conversationId: null,
      actorId: row.actorId,
      actorName: row.actor?.displayName ?? null,
      actorEmail: row.actor?.email ?? null,
      occurredAt: row.occurredAt.toISOString(),
      metadata: this.jsonObject(row.metadata),
    };
  }

  private jsonObject(value: Prisma.JsonValue): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : {};
  }

  private json(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }
}
