import { guestAccess } from "./client-access";
import type { PinnedConversationsResponse } from "@d-chat/contracts";
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";

import type { AuthPrincipal } from "../../common/auth-principal";
import { PrismaService } from "../../database/prisma.service";

export const MAX_PINNED_CONVERSATIONS = 8;

@Injectable()
export class PinnedConversationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    principal: AuthPrincipal,
  ): Promise<PinnedConversationsResponse> {
    const pins = await this.prisma.userConversationPin.findMany({
      where: {
        tenantId: principal.tenantId,
        userId: principal.userId,
        chat: {
          members: {
            some: {
              ...guestAccess(principal),
              tenantId: principal.tenantId,
              userId: principal.userId,
            },
          },
        },
      },
      select: { chatId: true },
      orderBy: [{ position: "asc" }, { updatedAt: "asc" }],
      take: MAX_PINNED_CONVERSATIONS,
    });
    return { pinnedConversationIds: pins.map((pin) => pin.chatId) };
  }

  async replace(
    principal: AuthPrincipal,
    conversationIds: string[],
    correlationId = randomUUID(),
  ): Promise<PinnedConversationsResponse> {
    if (new Set(conversationIds).size !== conversationIds.length) {
      throw new BadRequestException({
        code: "DUPLICATE_PINNED_CONVERSATION",
        message: "A conversation can only be pinned once.",
      });
    }

    await this.prisma.$transaction(async (transaction) => {
      // A user-scoped row lock makes complete replacements deterministic across
      // replicas without exposing PostgreSQL uniqueness errors to the client.
      await transaction.$queryRaw`
        SELECT id FROM "User"
        WHERE "tenantId" = ${principal.tenantId}::uuid
          AND id = ${principal.userId}::uuid
        FOR UPDATE
      `;

      const memberships = conversationIds.length
        ? await transaction.chatMember.findMany({
            where: {
              tenantId: principal.tenantId,
              userId: principal.userId,
              ...guestAccess(principal),
              chatId: { in: conversationIds },
            },
            select: { chatId: true },
          })
        : [];
      if (memberships.length !== conversationIds.length) {
        // Keep non-member, deleted and cross-tenant IDs indistinguishable.
        throw new NotFoundException({
          code: "CONVERSATION_NOT_FOUND",
          message: "One or more conversations are unavailable.",
        });
      }

      await transaction.userConversationPin.deleteMany({
        where: { tenantId: principal.tenantId, userId: principal.userId },
      });
      if (conversationIds.length) {
        await transaction.userConversationPin.createMany({
          data: conversationIds.map((chatId, position) => ({
            tenantId: principal.tenantId,
            userId: principal.userId,
            chatId,
            position,
          })),
        });
      }
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "user.pinned_conversations.update",
          resourceType: "user_preference",
          resourceId: principal.userId,
          metadata: { count: conversationIds.length, correlationId },
        },
      });
    });

    return { pinnedConversationIds: [...conversationIds] };
  }
}
