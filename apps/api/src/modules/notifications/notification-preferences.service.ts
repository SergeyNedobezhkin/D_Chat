import type {
  NotificationPreferences,
  NotificationPreferencesResponse,
} from "@d-chat/contracts";
import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { GlobalNotificationPreference } from "@prisma/client";
import { randomUUID } from "node:crypto";

import type { AuthPrincipal } from "../../common/auth-principal";
import { PrismaService } from "../../database/prisma.service";
import type { UpdateNotificationPreferencesDto } from "./dto/update-notification-preferences.dto";

const PREFERENCE_FIELDS = [
  "pushEnabled",
  "messageNotifications",
  "callNotifications",
  "showPreviews",
  "soundEnabled",
] as const;

@Injectable()
export class NotificationPreferencesService {
  constructor(private readonly prisma: PrismaService) {}

  async get(
    principal: AuthPrincipal,
  ): Promise<NotificationPreferencesResponse> {
    const row = await this.prisma.globalNotificationPreference.findUnique({
      where: {
        tenantId_userId: {
          tenantId: principal.tenantId,
          userId: principal.userId,
        },
      },
    });
    return { preferences: row ? this.toPreferences(row) : this.defaults() };
  }

  async update(
    principal: AuthPrincipal,
    input: UpdateNotificationPreferencesDto,
    correlationId = randomUUID(),
  ): Promise<NotificationPreferencesResponse> {
    const changedFields = PREFERENCE_FIELDS.filter(
      (field) => input[field] !== undefined,
    );
    if (!changedFields.length) {
      throw new BadRequestException({
        code: "NOTIFICATION_PREFERENCES_PATCH_EMPTY",
        message: "At least one notification preference is required.",
      });
    }

    const preferences = await this.prisma.$transaction(async (transaction) => {
      // Serialize partial updates for one viewer so unrelated fields are not
      // overwritten by concurrent patches.
      const users = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "User"
        WHERE "tenantId" = ${principal.tenantId}::uuid
          AND "id" = ${principal.userId}::uuid
        FOR UPDATE
      `;
      if (!users.length) throw new UnauthorizedException("Session has been revoked");

      const currentRow = await transaction.globalNotificationPreference.findUnique({
        where: {
          tenantId_userId: {
            tenantId: principal.tenantId,
            userId: principal.userId,
          },
        },
      });
      const current = currentRow ? this.toPreferences(currentRow) : this.defaults();
      const next = Object.fromEntries(
        PREFERENCE_FIELDS.map((field) => [
          field,
          changedFields.includes(field) ? input[field]! : current[field],
        ]),
      ) as Omit<NotificationPreferences, "updatedAt">;

      const saved = await transaction.globalNotificationPreference.upsert({
        where: {
          tenantId_userId: {
            tenantId: principal.tenantId,
            userId: principal.userId,
          },
        },
        create: {
          tenantId: principal.tenantId,
          userId: principal.userId,
          ...next,
        },
        update: next,
      });
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "notification.preferences.updated",
          resourceType: "user",
          resourceId: principal.userId,
          metadata: { changedFields, correlationId },
        },
      });
      return this.toPreferences(saved);
    });
    return { preferences };
  }

  private defaults(): NotificationPreferences {
    return {
      pushEnabled: true,
      messageNotifications: true,
      callNotifications: true,
      showPreviews: false,
      soundEnabled: true,
      updatedAt: null,
    };
  }

  private toPreferences(
    row: GlobalNotificationPreference,
  ): NotificationPreferences {
    return {
      pushEnabled: row.pushEnabled,
      messageNotifications: row.messageNotifications,
      callNotifications: row.callNotifications,
      showPreviews: row.showPreviews,
      soundEnabled: row.soundEnabled,
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
