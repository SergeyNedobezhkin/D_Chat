import type {
  ConversationPin,
  ConversationPinResponse,
  MessageKind,
} from "@d-chat/contracts";
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";

import type { AuthPrincipal } from "../../common/auth-principal";
import { PrismaService } from "../../database/prisma.service";
import { ChatService } from "./chat.service";

const PIN_BODY_LIMIT = 240;
const VISIBLE_MESSAGE_KINDS = new Set<MessageKind>([
  "TEXT",
  "SYSTEM",
  "FILE",
  "VOICE",
  "VIDEO",
]);

type ConversationPinWithMessage = Prisma.ConversationPinGetPayload<{
  include: {
    message: { include: { sender: { select: { displayName: true } } } };
  };
}>;

@Injectable()
export class ConversationPinService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chats: ChatService,
  ) {}

  async get(
    principal: AuthPrincipal,
    conversationId: string,
  ): Promise<ConversationPinResponse> {
    await this.chats.assertMember(principal, conversationId);
    return {
      conversationId,
      pin: await this.loadCurrentPin(principal, conversationId),
    };
  }

  async put(
    principal: AuthPrincipal,
    conversationId: string,
    messageId: string,
    correlationId = randomUUID(),
  ): Promise<ConversationPinResponse> {
    await this.prisma.$transaction(async (transaction) => {
      const membership = await this.chats.assertMember(
        principal,
        conversationId,
        transaction,
      );
      this.assertCanManagePin(principal, membership);
      const message = await transaction.message.findFirst({
        where: {
          tenantId: principal.tenantId,
          chatId: conversationId,
          id: messageId,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!message) {
        throw new NotFoundException({
          code: "PIN_MESSAGE_NOT_FOUND",
          message: "The requested message is unavailable for pinning.",
        });
      }

      await transaction.conversationPin.upsert({
        where: {
          tenantId_chatId: {
            tenantId: principal.tenantId,
            chatId: conversationId,
          },
        },
        create: {
          tenantId: principal.tenantId,
          chatId: conversationId,
          messageId,
          pinnedById: principal.userId,
        },
        update: {
          messageId,
          pinnedById: principal.userId,
          pinnedAt: new Date(),
        },
      });
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "conversation.pin",
          resourceType: "conversation_pin",
          resourceId: conversationId,
          metadata: { messageId, correlationId },
        },
      });
    });

    return {
      conversationId,
      pin: await this.loadCurrentPin(principal, conversationId),
    };
  }

  async delete(
    principal: AuthPrincipal,
    conversationId: string,
    correlationId = randomUUID(),
  ): Promise<ConversationPinResponse> {
    await this.prisma.$transaction(async (transaction) => {
      const membership = await this.chats.assertMember(
        principal,
        conversationId,
        transaction,
      );
      this.assertCanManagePin(principal, membership);
      const current = await transaction.conversationPin.findUnique({
        where: {
          tenantId_chatId: {
            tenantId: principal.tenantId,
            chatId: conversationId,
          },
        },
        select: { messageId: true },
      });
      if (!current) return;

      const removed = await transaction.conversationPin.deleteMany({
        where: {
          tenantId: principal.tenantId,
          chatId: conversationId,
          messageId: current.messageId,
        },
      });
      if (removed.count === 1) {
        await transaction.auditLog.create({
          data: {
            tenantId: principal.tenantId,
            actorId: principal.userId,
            action: "conversation.unpin",
            resourceType: "conversation_pin",
            resourceId: conversationId,
            metadata: { messageId: current.messageId, correlationId },
          },
        });
      }
    });
    return { conversationId, pin: null };
  }

  private assertCanManagePin(
    principal: AuthPrincipal,
    membership: {
      role: "OWNER" | "ADMIN" | "MEMBER" | "GUEST";
      canPost: boolean;
      chat: { type: "DIRECT" | "GROUP" | "CHANNEL" | "CLIENT" };
    },
  ): void {
    const tenantAdministrator = principal.roles.some(
      (role) => role === "OWNER" || role === "ADMIN",
    );
    const conversationAdministrator =
      membership.role === "OWNER" || membership.role === "ADMIN";
    const regularMemberCanPin =
      (membership.chat.type === "DIRECT" ||
        membership.chat.type === "GROUP") &&
      membership.role === "MEMBER" &&
      membership.canPost;
    if (
      !tenantAdministrator &&
      !conversationAdministrator &&
      !regularMemberCanPin
    ) {
      throw new ForbiddenException({
        code: "PIN_FORBIDDEN",
        message: "You cannot manage the pinned topic in this conversation.",
      });
    }
  }

  private async loadCurrentPin(
    principal: AuthPrincipal,
    conversationId: string,
  ): Promise<ConversationPin | null> {
    const row: ConversationPinWithMessage | null =
      await this.prisma.conversationPin.findUnique({
        where: {
          tenantId_chatId: {
            tenantId: principal.tenantId,
            chatId: conversationId,
          },
        },
        include: {
          message: {
            include: { sender: { select: { displayName: true } } },
          },
        },
      });
    if (!row) return null;

    const message = row.message;
    if (
      message.chatId !== conversationId ||
      message.deletedAt !== null ||
      typeof message.text !== "string" ||
      !message.sender?.displayName ||
      !VISIBLE_MESSAGE_KINDS.has(message.kind)
    ) {
      // Do not remove a newer pin written concurrently after this read.
      await this.prisma.conversationPin.deleteMany({
        where: {
          tenantId: principal.tenantId,
          chatId: conversationId,
          messageId: row.messageId,
        },
      });
      return null;
    }

    return {
      id: message.id,
      body: this.truncateBody(message.text),
      sender: { displayName: message.sender.displayName },
      kind: message.kind,
      createdAt: message.createdAt.toISOString(),
      pinnedAt: row.pinnedAt.toISOString(),
    };
  }

  private truncateBody(body: string): string {
    const characters = Array.from(body);
    if (characters.length <= PIN_BODY_LIMIT) return body;
    return `${characters.slice(0, PIN_BODY_LIMIT - 1).join("")}…`;
  }
}
