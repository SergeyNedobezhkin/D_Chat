import { guestAccess } from "./client-access";
import type {
  ConversationNotificationPreferences,
  ConversationNotificationPreferencesResponse,
  ConversationNotificationMode,
} from "@d-chat/contracts";
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  Prisma,
  type ConversationNotificationPreference,
} from "@prisma/client";
import { randomUUID } from "node:crypto";

import type { AuthPrincipal } from "../../common/auth-principal";
import { PrismaService } from "../../database/prisma.service";
import type { UpdateConversationNotificationPreferencesDto } from "./dto/chat.dto";

const PREFERENCE_FIELDS = ["mode", "callNotifications", "mutedUntil"] as const;
const MAX_MUTE_DURATION_MS = 365 * 24 * 60 * 60 * 1000;

@Injectable()
export class NotificationPreferencesService {
  constructor(private readonly prisma: PrismaService) {}

  async get(
    principal: AuthPrincipal,
    conversationId: string,
  ): Promise<ConversationNotificationPreferencesResponse> {
    await this.assertMember(this.prisma, principal, conversationId);
    const row = await this.prisma.conversationNotificationPreference.findUnique({
      where: {
        chatId_userId: { chatId: conversationId, userId: principal.userId },
      },
    });
    return {
      preferences: row
        ? this.normalize(this.toPreferences(row))
        : this.defaults(conversationId),
    };
  }

  async update(
    principal: AuthPrincipal,
    conversationId: string,
    input: UpdateConversationNotificationPreferencesDto,
    correlationId = randomUUID(),
  ): Promise<ConversationNotificationPreferencesResponse> {
    const changedFields = PREFERENCE_FIELDS.filter(
      (field) => input[field] !== undefined,
    );
    if (!changedFields.length) {
      throw new BadRequestException({
        code: "CONVERSATION_NOTIFICATION_PATCH_EMPTY",
        message: "At least one conversation notification preference is required.",
      });
    }

    const preferences = await this.prisma.$transaction(async (transaction) => {
      // Serialize partial updates for the same viewer and chat so concurrent
      // patches cannot silently overwrite each other's unrelated fields.
      const membership = await transaction.$queryRaw<Array<{ chatId: string }>>`
        SELECT "chatId" FROM "ChatMember"
        WHERE "tenantId" = ${principal.tenantId}::uuid
          AND "chatId" = ${conversationId}::uuid
          AND "userId" = ${principal.userId}::uuid
        FOR UPDATE
      `;
      if (!membership.length) this.throwNotFound();
      // Reuse GET/reset policy while the membership is locked against removal.
      await this.assertMember(transaction, principal, conversationId);

      const currentRow =
        await transaction.conversationNotificationPreference.findUnique({
          where: {
            chatId_userId: { chatId: conversationId, userId: principal.userId },
          },
        });
      const current = currentRow
        ? this.normalize(this.toPreferences(currentRow))
        : this.defaults(conversationId);
      const mode = changedFields.includes("mode")
        ? input.mode!
        : current.mode;
      const callNotifications = changedFields.includes("callNotifications")
        ? input.callNotifications!
        : current.callNotifications;
      let mutedUntil = changedFields.includes("mutedUntil")
        ? this.parseMutedUntil(input.mutedUntil)
        : this.parseStoredDate(current.mutedUntil);
      if (mode !== "muted") {
        if (changedFields.includes("mutedUntil") && mutedUntil !== null) {
          throw new BadRequestException({
            code: "MUTED_UNTIL_REQUIRES_MUTED_MODE",
            message: "mutedUntil can only be set when mode is muted.",
          });
        }
        mutedUntil = null;
      }

      const saved = await transaction.conversationNotificationPreference.upsert({
        where: {
          chatId_userId: { chatId: conversationId, userId: principal.userId },
        },
        create: {
          tenantId: principal.tenantId,
          chatId: conversationId,
          userId: principal.userId,
          mode,
          callNotifications,
          mutedUntil,
        },
        update: { mode, callNotifications, mutedUntil },
      });
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "notification.conversation_preferences.updated",
          resourceType: "conversation_notification_preferences",
          resourceId: `${conversationId}:${principal.userId}`,
          metadata: { changedFields, correlationId },
        },
      });
      return this.toPreferences(saved);
    });
    return { preferences };
  }

  async reset(
    principal: AuthPrincipal,
    conversationId: string,
    correlationId = randomUUID(),
  ): Promise<ConversationNotificationPreferencesResponse> {
    await this.prisma.$transaction(async (transaction) => {
      await this.assertMember(transaction, principal, conversationId);
      await transaction.conversationNotificationPreference.deleteMany({
        where: {
          tenantId: principal.tenantId,
          chatId: conversationId,
          userId: principal.userId,
        },
      });
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "notification.conversation_preferences.reset",
          resourceType: "conversation_notification_preferences",
          resourceId: `${conversationId}:${principal.userId}`,
          metadata: { correlationId },
        },
      });
    });
    return { preferences: this.defaults(conversationId) };
  }

  private async assertMember(
    client: Pick<Prisma.TransactionClient, "chatMember">,
    principal: AuthPrincipal,
    conversationId: string,
  ): Promise<void> {
    const membership = await client.chatMember.findUnique({
      where: {
        ...guestAccess(principal),
        tenantId_chatId_userId: {
          tenantId: principal.tenantId,
          chatId: conversationId,
          userId: principal.userId,
        },
      },
      select: { chatId: true },
    });
    if (!membership) this.throwNotFound();
  }

  private throwNotFound(): never {
    throw new NotFoundException({
      code: "CONVERSATION_NOT_FOUND",
      message: "Conversation not found.",
    });
  }

  private defaults(
    conversationId: string,
  ): ConversationNotificationPreferences {
    return {
      conversationId,
      mode: "all",
      callNotifications: true,
      mutedUntil: null,
      updatedAt: null,
    };
  }

  private toPreferences(
    row: ConversationNotificationPreference,
  ): ConversationNotificationPreferences {
    return {
      conversationId: row.chatId,
      mode: row.mode as ConversationNotificationMode,
      callNotifications: row.callNotifications,
      mutedUntil: row.mutedUntil?.toISOString() ?? null,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private normalize(
    preferences: ConversationNotificationPreferences,
  ): ConversationNotificationPreferences {
    if (
      preferences.mode === "muted" &&
      preferences.mutedUntil !== null &&
      Date.parse(preferences.mutedUntil) <= Date.now()
    ) {
      return { ...preferences, mode: "all", mutedUntil: null };
    }
    return preferences;
  }

  private parseMutedUntil(value: string | null | undefined): Date | null {
    if (value === undefined || value === null || value === "") return null;
    const timestamp = Date.parse(value);
    const now = Date.now();
    if (
      !Number.isFinite(timestamp) ||
      timestamp < now + 60_000 ||
      timestamp > now + MAX_MUTE_DURATION_MS
    ) {
      throw new BadRequestException({
        code: "INVALID_MUTED_UNTIL",
        message: "mutedUntil must be between one minute and one year from now.",
      });
    }
    return new Date(timestamp);
  }

  private parseStoredDate(value: string | null): Date | null {
    return value === null ? null : new Date(value);
  }
}
