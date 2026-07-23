import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import type { AuthPrincipal } from "../common/auth-principal";
import { PrismaService } from "../database/prisma.service";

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

  private json(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }
}
