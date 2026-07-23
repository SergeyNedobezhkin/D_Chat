import {
  DOMAIN_EVENT_TYPES,
  MESSAGE_KINDS,
  type ChatSummary,
  type CrmEntityLink,
  type CursorPage,
  type MessageKind,
  type MessageView,
  type TypedDomainEvent,
} from "@d-chat/contracts";
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import {
  Prisma,
  type Chat,
  type Message,
} from "@prisma/client";
import { randomUUID } from "node:crypto";

import type { AuthPrincipal } from "../../common/auth-principal";
import { PrismaService } from "../../database/prisma.service";
import { OutboxService } from "../../outbox/outbox.service";
import {
  INTERNAL_CHAT_EVENTS,
  type InternalMessageCreatedEvent,
  type InternalMessageReadEvent,
} from "./chat.events";
import type {
  ListMessagesQueryDto,
  SendMessageDto,
} from "./dto/chat.dto";

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly events: EventEmitter2,
  ) {}

  async listChats(principal: AuthPrincipal): Promise<ChatSummary[]> {
    const chats = await this.prisma.chat.findMany({
      where: {
        tenantId: principal.tenantId,
        members: { some: { userId: principal.userId } },
      },
      include: {
        members: {
          include: {
            user: {
              select: {
                id: true,
                displayName: true,
                avatarUrl: true,
              },
            },
          },
        },
        messages: {
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
      orderBy: { updatedAt: "desc" },
      take: 100,
    });

    return Promise.all(
      chats.map(async (chat): Promise<ChatSummary> => {
        const membership = chat.members.find(
          ({ userId }) => userId === principal.userId,
        );
        const unreadCount = await this.prisma.message.count({
          where: {
            tenantId: principal.tenantId,
            chatId: chat.id,
            senderId: { not: principal.userId },
            deletedAt: null,
            createdAt: {
              gt: membership?.lastReadAt ?? membership?.joinedAt ?? chat.createdAt,
            },
          },
        });

        return {
          id: chat.id,
          tenantId: chat.tenantId,
          type: chat.type,
          scope: chat.scope,
          title: chat.title,
          avatarUrl: chat.avatarUrl,
          unreadCount,
          lastMessage: chat.messages[0]
            ? this.toMessageView(chat.messages[0])
            : null,
          participants: chat.members.map((member) => ({
            userId: member.user.id,
            displayName: member.user.displayName,
            avatarUrl: member.user.avatarUrl,
            role: member.role,
          })),
          crmLink: this.toCrmLink(chat),
          updatedAt: chat.updatedAt.toISOString(),
        };
      }),
    );
  }

  async listMessages(
    principal: AuthPrincipal,
    chatId: string,
    query: ListMessagesQueryDto,
  ): Promise<CursorPage<MessageView>> {
    await this.assertMember(principal, chatId);
    const limit = Math.min(query.limit ?? 50, 100);
    const records = await this.prisma.message.findMany({
      where: {
        tenantId: principal.tenantId,
        chatId,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
      ...(query.cursor
        ? { cursor: { id: query.cursor }, skip: 1 }
        : {}),
    });

    return {
      items: records.map((message) => this.toMessageView(message)),
      nextCursor:
        records.length === limit ? records[records.length - 1]?.id ?? null : null,
    };
  }

  async sendMessage(
    principal: AuthPrincipal,
    chatId: string,
    input: SendMessageDto,
    correlationId = randomUUID(),
  ): Promise<MessageView> {
    const membership = await this.assertMember(principal, chatId);
    if (
      input.kind !== undefined &&
      !MESSAGE_KINDS.includes(input.kind as MessageKind)
    ) {
      throw new BadRequestException("Unsupported message kind");
    }
    if (input.text !== undefined && typeof input.text !== "string") {
      throw new BadRequestException("Message text must be a string");
    }
    if ((input.text?.length ?? 0) > 32_000) {
      throw new BadRequestException("Message text is too long");
    }
    if (
      input.metadata !== undefined &&
      (typeof input.metadata !== "object" ||
        input.metadata === null ||
        Array.isArray(input.metadata))
    ) {
      throw new BadRequestException("Message metadata must be an object");
    }
    const kind: MessageKind = input.kind ?? "TEXT";
    if (kind === "TEXT" && !input.text?.trim()) {
      throw new BadRequestException("Text message cannot be empty");
    }

    if (input.replyToMessageId) {
      const replyExists = await this.prisma.message.count({
        where: {
          id: input.replyToMessageId,
          tenantId: principal.tenantId,
          chatId,
        },
      });
      if (!replyExists) {
        throw new BadRequestException("Reply target is outside this chat");
      }
    }

    const existing = await this.prisma.message.findUnique({
      where: {
        chatId_clientMessageId: {
          chatId,
          clientMessageId: input.clientMessageId,
        },
      },
    });
    if (existing) {
      return this.toMessageView(existing);
    }

    let created: Message;
    try {
      created = await this.prisma.$transaction(async (transaction) => {
        const message = await transaction.message.create({
          data: {
            tenantId: principal.tenantId,
            chatId,
            senderId: principal.userId,
            clientMessageId: input.clientMessageId,
            kind,
            text: input.text?.trim(),
            replyToMessageId: input.replyToMessageId,
            metadata: this.toJsonInput(input.metadata ?? {}),
          },
        });
        await transaction.chat.update({
          where: { id: chatId },
          data: { updatedAt: message.createdAt },
        });

        const view = this.toMessageView(message);
        const crmLink = this.toCrmLink(membership.chat);
        const contentIncluded =
          crmLink === null || membership.chat.crmContentSyncEnabled;
        const eventMessage: MessageView = contentIncluded
          ? view
          : {
              ...view,
              text: null,
              metadata: { contentOmitted: true },
            };
        const event: TypedDomainEvent<"chat.message.created.v1"> = {
          id: randomUUID(),
          type: DOMAIN_EVENT_TYPES.MESSAGE_CREATED,
          schemaVersion: 1,
          tenantId: principal.tenantId,
          aggregateType: "message",
          aggregateId: message.id,
          occurredAt: message.createdAt.toISOString(),
          actorId: principal.userId,
          correlationId,
          causationId: null,
          payload: {
            message: eventMessage,
            crmLink,
            contentIncluded,
          },
        };
        await this.outbox.append(transaction, event);
        await transaction.auditLog.create({
          data: {
            tenantId: principal.tenantId,
            actorId: principal.userId,
            action: "chat.message.send",
            resourceType: "message",
            resourceId: message.id,
            metadata: this.toJsonInput({
              chatId,
              kind,
              correlationId,
            }),
          },
        });
        return message;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const duplicate = await this.prisma.message.findUnique({
          where: {
            chatId_clientMessageId: {
              chatId,
              clientMessageId: input.clientMessageId,
            },
          },
        });
        if (duplicate) {
          return this.toMessageView(duplicate);
        }
      }
      throw error;
    }

    const view = this.toMessageView(created);
    const localEvent: InternalMessageCreatedEvent = { message: view };
    this.events.emit(INTERNAL_CHAT_EVENTS.MESSAGE_CREATED, localEvent);
    return view;
  }

  async markRead(
    principal: AuthPrincipal,
    chatId: string,
    messageId: string,
    correlationId = randomUUID(),
  ): Promise<void> {
    await this.assertMember(principal, chatId);
    const message = await this.prisma.message.findFirst({
      where: {
        id: messageId,
        chatId,
        tenantId: principal.tenantId,
      },
      select: { id: true, createdAt: true },
    });
    if (!message) {
      throw new NotFoundException("Message not found");
    }

    const readAt = new Date();
    await this.prisma.$transaction(async (transaction) => {
      await transaction.messageRead.upsert({
        where: {
          messageId_userId: {
            messageId,
            userId: principal.userId,
          },
        },
        create: {
          tenantId: principal.tenantId,
          chatId,
          messageId,
          userId: principal.userId,
          readAt,
        },
        update: { readAt },
      });
      await transaction.chatMember.update({
        where: {
          chatId_userId: {
            chatId,
            userId: principal.userId,
          },
        },
        data: { lastReadAt: readAt },
      });

      const event: TypedDomainEvent<"chat.message.read.v1"> = {
        id: randomUUID(),
        type: DOMAIN_EVENT_TYPES.MESSAGE_READ,
        schemaVersion: 1,
        tenantId: principal.tenantId,
        aggregateType: "message",
        aggregateId: messageId,
        occurredAt: readAt.toISOString(),
        actorId: principal.userId,
        correlationId,
        causationId: null,
        payload: {
          chatId,
          messageId,
          readerId: principal.userId,
          readAt: readAt.toISOString(),
        },
      };
      await this.outbox.append(transaction, event);
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "chat.message.read",
          resourceType: "message",
          resourceId: messageId,
          metadata: this.toJsonInput({
            chatId,
            correlationId,
            readAt: readAt.toISOString(),
          }),
        },
      });
    });

    const localEvent: InternalMessageReadEvent = {
      tenantId: principal.tenantId,
      chatId,
      messageId,
      userId: principal.userId,
      readAt: readAt.toISOString(),
    };
    this.events.emit(INTERNAL_CHAT_EVENTS.MESSAGE_READ, localEvent);
  }

  async assertMember(principal: AuthPrincipal, chatId: string) {
    const membership = await this.prisma.chatMember.findUnique({
      where: {
        chatId_userId: {
          chatId,
          userId: principal.userId,
        },
      },
      include: { chat: true },
    });
    if (
      !membership ||
      membership.tenantId !== principal.tenantId ||
      membership.chat.tenantId !== principal.tenantId
    ) {
      throw new ForbiddenException("Chat membership required");
    }
    return membership;
  }

  private toMessageView(message: Message): MessageView {
    return {
      id: message.id,
      tenantId: message.tenantId,
      chatId: message.chatId,
      senderId: message.senderId,
      clientMessageId: message.clientMessageId,
      kind: message.kind,
      text: message.text,
      replyToMessageId: message.replyToMessageId,
      metadata: this.toJsonObject(message.metadata),
      createdAt: message.createdAt.toISOString(),
      editedAt: message.editedAt?.toISOString() ?? null,
      deletedAt: message.deletedAt?.toISOString() ?? null,
    };
  }

  private toCrmLink(
    chat: Pick<
      Chat,
      "crmProvider" | "crmEntityType" | "crmExternalId"
    >,
  ): CrmEntityLink | null {
    if (!chat.crmProvider || !chat.crmEntityType || !chat.crmExternalId) {
      return null;
    }
    return {
      provider: chat.crmProvider,
      entityType: chat.crmEntityType,
      externalId: chat.crmExternalId,
    };
  }

  private toJsonInput(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }

  private toJsonObject(value: Prisma.JsonValue): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }
}
