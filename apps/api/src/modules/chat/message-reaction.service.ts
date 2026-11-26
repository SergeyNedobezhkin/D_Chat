import {
  DOMAIN_EVENT_TYPES,
  type ToggleMessageReactionResponse,
  type TypedDomainEvent,
} from "@d-chat/contracts";
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";

import type { AuthPrincipal } from "../../common/auth-principal";
import { PrismaService } from "../../database/prisma.service";
import { OutboxService } from "../../outbox/outbox.service";
import { TenantLimitsService } from "../../tenant-limits/tenant-limits.service";
import { ChatService } from "./chat.service";
import type { ToggleMessageReactionDto } from "./dto/chat.dto";
import { loadReactionAggregates } from "./reaction-aggregates";

const OPERATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

type ToggleResult =
  | {
      changed: true;
      active: boolean;
      deduplicated: false;
      outboxEventId: string;
    }
  | {
      changed: false;
      deduplicated: true;
      outboxEventId: string | null;
    };

@Injectable()
export class MessageReactionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chats: ChatService,
    private readonly outbox: OutboxService,
    private readonly tenantLimits: TenantLimitsService,
  ) {}

  async toggle(
    principal: AuthPrincipal,
    conversationId: string,
    messageId: string,
    input: ToggleMessageReactionDto,
    correlationId = randomUUID(),
  ): Promise<ToggleMessageReactionResponse> {
    const emoji = input.emoji;
    const clientNonce = input.clientNonce || null;
    const operationScope = `reaction.toggle:${messageId}`;
    const requestHash = createHash("sha256")
      .update(JSON.stringify({ conversationId, messageId, emoji }))
      .digest("hex");
    const limits = await this.tenantLimits.get(principal.tenantId);

    const result = await this.prisma.$transaction(async (transaction) => {
      const membership = await this.chats.assertMember(
        principal,
        conversationId,
        transaction,
      );
      if (!membership.canPost) {
        throw new ForbiddenException({
          code: "POSTING_DISABLED",
          message: "Posting is disabled for this chat member.",
        });
      }
      // Serialize toggles for a target so parallel requests cannot write
      // duplicate audit/outbox records or lose the final active state.
      const target = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "Message"
        WHERE "tenantId" = ${principal.tenantId}::uuid
          AND "chatId" = ${conversationId}::uuid
          AND id = ${messageId}::uuid
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;
      if (!target.length) {
        throw new NotFoundException({
          code: "MESSAGE_NOT_FOUND",
          message: "Message not found.",
        });
      }

      if (clientNonce) {
        await transaction.operationRequest.deleteMany({
          where: {
            tenantId: principal.tenantId,
            actorId: principal.userId,
            expiresAt: { lt: new Date() },
          },
        });
        const operation = await transaction.operationRequest.findUnique({
          where: {
            tenantId_actorId_scope_clientNonce: {
              tenantId: principal.tenantId,
              actorId: principal.userId,
              scope: operationScope,
              clientNonce,
            },
          },
        });
        if (operation) {
          if (operation.requestHash !== requestHash) {
            throw new ConflictException({
              code: "IDEMPOTENCY_KEY_REUSED",
              message: "clientNonce was already used with a different request.",
            });
          }
          return {
            changed: false,
            deduplicated: true,
            outboxEventId: operation.outboxEventId,
          } satisfies ToggleResult;
        }
      }

      await this.outbox.assertCapacity(
        principal.tenantId,
        limits.outboxMaxBacklog,
      );
      const existing = await transaction.messageReaction.findUnique({
        where: {
          tenantId_messageId_userId_emoji: {
            tenantId: principal.tenantId,
            messageId,
            userId: principal.userId,
            emoji,
          },
        },
        select: { emoji: true },
      });
      const active = !existing;
      const now = new Date();
      const outboxEventId = randomUUID();
      if (active) {
        await transaction.messageReaction.create({
          data: {
            tenantId: principal.tenantId,
            messageId,
            userId: principal.userId,
            emoji,
            createdAt: now,
          },
        });
      } else {
        await transaction.messageReaction.delete({
          where: {
            tenantId_messageId_userId_emoji: {
              tenantId: principal.tenantId,
              messageId,
              userId: principal.userId,
              emoji,
            },
          },
        });
      }

      const eventType = active
        ? DOMAIN_EVENT_TYPES.MESSAGE_REACTION_ADDED
        : DOMAIN_EVENT_TYPES.MESSAGE_REACTION_REMOVED;
      const event: TypedDomainEvent<
        | "chat.message.reaction.added.v1"
        | "chat.message.reaction.removed.v1"
      > = {
        id: outboxEventId,
        type: eventType,
        schemaVersion: 1,
        tenantId: principal.tenantId,
        aggregateType: "chat",
        aggregateId: conversationId,
        occurredAt: now.toISOString(),
        actorId: principal.userId,
        correlationId,
        causationId: null,
        payload: {
          chatId: conversationId,
          messageId,
          actorId: principal.userId,
          emoji,
          active,
        },
      };
      await this.outbox.append(transaction, event);
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: active ? "message.reaction.add" : "message.reaction.remove",
          resourceType: "message",
          resourceId: messageId,
          metadata: { chatId: conversationId, emoji, correlationId },
        },
      });
      if (clientNonce) {
        await transaction.operationRequest.create({
          data: {
            tenantId: principal.tenantId,
            actorId: principal.userId,
            scope: operationScope,
            clientNonce,
            requestHash,
            entityId: messageId,
            outboxEventId,
            createdAt: now,
            expiresAt: new Date(now.getTime() + OPERATION_RETENTION_MS),
          },
        });
      }
      return {
        changed: true,
        active,
        deduplicated: false,
        outboxEventId,
      } satisfies ToggleResult;
    });

    const reactions =
      (await loadReactionAggregates(this.prisma, principal, [messageId])).get(
        messageId,
      ) ?? [];
    return {
      conversationId,
      messageId,
      reactions,
      changed: result.changed,
      active: result.changed
        ? result.active
        : reactions.some(
            (reaction) => reaction.emoji === emoji && reaction.mine,
          ),
      deduplicated: result.deduplicated,
      outboxEventId: result.outboxEventId,
    };
  }
}
