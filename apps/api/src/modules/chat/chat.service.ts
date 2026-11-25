import {
  DOMAIN_EVENT_TYPES,
  MESSAGE_KINDS,
  type ChatSummary,
  type CreateChatResponse,
  type CrmEntityLink,
  type CursorPage,
  type MessageKind,
  type MessageView,
  type TypedDomainEvent,
} from "@d-chat/contracts";
import {
  BadRequestException,
  ConflictException,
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
import { createHash, randomUUID } from "node:crypto";

import type { AuthPrincipal } from "../../common/auth-principal";
import { PrismaService } from "../../database/prisma.service";
import { OutboxService } from "../../outbox/outbox.service";
import { TenantLimitsService } from "../../tenant-limits/tenant-limits.service";
import {
  decodeCursor,
  encodeCursor,
  isLegacyUuidCursor,
} from "./chat-cursor";
import {
  INTERNAL_CHAT_EVENTS,
  type InternalMessageCreatedEvent,
  type InternalMessageReadEvent,
} from "./chat.events";
import type {
  CreateChatDto,
  ListChatsQueryDto,
  ListMessagesQueryDto,
  SendMessageDto,
} from "./dto/chat.dto";

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly events: EventEmitter2,
    private readonly tenantLimits: TenantLimitsService,
  ) {}

  async createChat(
    principal: AuthPrincipal,
    input: CreateChatDto,
    correlationId = randomUUID(),
  ): Promise<CreateChatResponse> {
    const title = input.title.trim();
    const memberIds = [
      ...new Set(
        (input.memberIds ?? []).filter((id) => id !== principal.userId),
      ),
    ].sort();
    if (input.type === "DIRECT" && memberIds.length !== 1) {
      throw new BadRequestException({
        code: "INVALID_PARTICIPANTS",
        message: "A direct chat requires exactly one other participant.",
      });
    }
    if (
      input.type === "CHANNEL" &&
      !principal.roles.some((role) => role === "OWNER" || role === "ADMIN")
    ) {
      throw new ForbiddenException({
        code: "ROLE_FORBIDDEN",
        message: "Only owners and administrators can create channels.",
      });
    }
    const directKey =
      input.type === "DIRECT"
        ? this.directConversationKey(principal.userId, memberIds[0]!)
        : null;
    const clientRequestHash = this.chatCreationPayloadHash(
      title,
      input.type,
      memberIds,
    );
    const requestKey = {
      tenantId: principal.tenantId,
      createdById: principal.userId,
      clientNonce: input.clientNonce,
    };
    const existing = await this.prisma.chat.findUnique({
      where: { tenantId_createdById_clientNonce: requestKey },
    });
    if (existing) {
      return this.replayChatCreation(principal, existing, clientRequestHash);
    }

    const limits = await this.tenantLimits.get(principal.tenantId);
    await this.outbox.assertCapacity(
      principal.tenantId,
      limits.outboxMaxBacklog,
    );

    let result: { chat: Chat; deduplicated: boolean };
    try {
      result = await this.prisma.$transaction(async (transaction) => {
        const participants = memberIds.length
          ? await transaction.user.findMany({
              where: {
                tenantId: principal.tenantId,
                id: { in: memberIds },
                status: "ACTIVE",
              },
              select: { id: true },
            })
          : [];
        if (participants.length !== memberIds.length) {
          throw new BadRequestException({
            code: "INVALID_PARTICIPANTS",
            message: "One or more participants are unavailable in this tenant.",
          });
        }

        if (directKey) {
          const existingDirect = await this.findExistingDirectChat(
            transaction,
            principal,
            directKey,
            memberIds[0]!,
          );
          if (existingDirect) {
            return { chat: existingDirect, deduplicated: true };
          }
        }

        const chat = await transaction.chat.create({
          data: {
            tenantId: principal.tenantId,
            createdById: principal.userId,
            clientNonce: input.clientNonce,
            clientRequestHash,
            directKey,
            type: input.type,
            scope: "INTERNAL",
            title,
          },
        });
        await transaction.chatMember.createMany({
          data: [
            {
              tenantId: principal.tenantId,
              chatId: chat.id,
              userId: principal.userId,
              role: "OWNER",
              canPost: true,
            },
            ...memberIds.map((userId) => ({
              tenantId: principal.tenantId,
              chatId: chat.id,
              userId,
              role: "MEMBER" as const,
              canPost: input.type !== "CHANNEL",
            })),
          ],
        });

        const event: TypedDomainEvent<"chat.created.v1"> = {
          id: randomUUID(),
          type: DOMAIN_EVENT_TYPES.CHAT_CREATED,
          schemaVersion: 1,
          tenantId: principal.tenantId,
          aggregateType: "chat",
          aggregateId: chat.id,
          occurredAt: chat.createdAt.toISOString(),
          actorId: principal.userId,
          correlationId,
          causationId: null,
          payload: {
            chatId: chat.id,
            title: chat.title,
            scope: chat.scope,
            crmLink: null,
          },
        };
        await this.outbox.append(transaction, event);
        await transaction.auditLog.create({
          data: {
            tenantId: principal.tenantId,
            actorId: principal.userId,
            action: "chat.create",
            resourceType: "chat",
            resourceId: chat.id,
            metadata: this.toJsonInput({
              type: chat.type,
              memberCount: memberIds.length + 1,
              correlationId,
            }),
          },
        });
        return { chat, deduplicated: false };
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const duplicate = await this.prisma.chat.findUnique({
          where: { tenantId_createdById_clientNonce: requestKey },
        });
        if (duplicate) {
          return this.replayChatCreation(
            principal,
            duplicate,
            clientRequestHash,
          );
        }
        if (directKey) {
          const duplicateDirect = await this.findExistingDirectChat(
            this.prisma,
            principal,
            directKey,
            memberIds[0]!,
          );
          if (duplicateDirect) {
            return {
              chat: await this.loadChatSummary(principal, duplicateDirect.id),
              deduplicated: true,
            };
          }
        }
      }
      throw error;
    }

    return {
      chat: await this.loadChatSummary(principal, result.chat.id),
      deduplicated: result.deduplicated,
    };
  }

  private async findExistingDirectChat(
    client: Pick<Prisma.TransactionClient, "chat">,
    principal: AuthPrincipal,
    directKey: string,
    otherUserId: string,
  ): Promise<Chat | null> {
    return client.chat.findFirst({
      where: {
        tenantId: principal.tenantId,
        type: "DIRECT",
        OR: [
          { directKey },
          {
            AND: [
              { members: { some: { userId: principal.userId } } },
              { members: { some: { userId: otherUserId } } },
              {
                members: {
                  every: {
                    userId: { in: [principal.userId, otherUserId] },
                  },
                },
              },
            ],
          },
        ],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  private directConversationKey(
    firstUserId: string,
    secondUserId: string,
  ): string {
    return createHash("sha256")
      .update(
        JSON.stringify([
          "chat-direct-v1",
          ...[firstUserId, secondUserId].sort(),
        ]),
        "utf8",
      )
      .digest("hex");
  }

  async listChats(principal: AuthPrincipal): Promise<ChatSummary[]> {
    const page = await this.listChatsPage(principal, { limit: 100 });
    return page.items;
  }

  async listChatsPage(
    principal: AuthPrincipal,
    query: Pick<ListChatsQueryDto, "cursor" | "limit">,
  ): Promise<CursorPage<ChatSummary>> {
    const tenantLimits = await this.tenantLimits.get(principal.tenantId);
    const limit = Math.min(
      query.limit ?? 50,
      tenantLimits.pageMaxItems,
      500,
    );
    const cursor = query.cursor
      ? decodeCursor(query.cursor, "chat")
      : undefined;
    const chats = await this.prisma.chat.findMany({
      where: {
        tenantId: principal.tenantId,
        members: { some: { userId: principal.userId } },
        ...(cursor
          ? {
              OR: [
                { updatedAt: { lt: cursor.at } },
                {
                  updatedAt: cursor.at,
                  id: { lt: cursor.id },
                },
              ],
            }
          : {}),
      },
      include: {
        members: {
          orderBy: { joinedAt: "asc" },
          take: 100,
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
        _count: {
          select: { members: true },
        },
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });

    const hasMore = chats.length > limit;
    const records = chats.slice(0, limit);
    const chatIds = records.map(({ id }) => id);
    const unreadRows = chatIds.length
      ? await this.prisma.$queryRaw<
          Array<{ chatId: string; unreadCount: bigint }>
        >(Prisma.sql`
          SELECT m."chatId", COUNT(*)::bigint AS "unreadCount"
          FROM "Message" m
          INNER JOIN "ChatMember" cm
            ON cm."chatId" = m."chatId"
            AND cm."tenantId" = m."tenantId"
            AND cm."userId" = ${principal.userId}::uuid
          WHERE m."tenantId" = ${principal.tenantId}::uuid
            AND m."chatId" IN (${Prisma.join(
              chatIds.map((chatId) => Prisma.sql`${chatId}::uuid`),
            )})
            AND m."senderId" IS NOT NULL
            AND m."senderId" <> ${principal.userId}::uuid
            AND m."deletedAt" IS NULL
            AND m."createdAt" > COALESCE(cm."lastReadAt", cm."joinedAt")
          GROUP BY m."chatId"
        `)
      : [];
    const unreadByChat = new Map(
      unreadRows.map((row) => [row.chatId, Number(row.unreadCount)]),
    );
    const items = records.map(
      (chat): ChatSummary => ({
          id: chat.id,
          tenantId: chat.tenantId,
          type: chat.type,
          scope: chat.scope,
          title: chat.title,
          avatarUrl: chat.avatarUrl,
          unreadCount: unreadByChat.get(chat.id) ?? 0,
          lastMessage: chat.messages[0]
            ? this.toMessageView(chat.messages[0])
            : null,
          participants: chat.members.map((member) => ({
            userId: member.user.id,
            displayName: member.user.displayName,
            avatarUrl: member.user.avatarUrl,
            role: member.role,
            canPost: member.canPost,
          })),
          participantCount: chat._count.members,
          participantsTruncated:
            chat._count.members > chat.members.length,
          crmLink: this.toCrmLink(chat),
          updatedAt: chat.updatedAt.toISOString(),
        }),
    );
    const last = items[items.length - 1];
    return {
      items,
      nextCursor:
        hasMore && last
          ? encodeCursor("chat", new Date(last.updatedAt), last.id)
          : null,
    };
  }

  async listMessages(
    principal: AuthPrincipal,
    chatId: string,
    query: ListMessagesQueryDto,
  ): Promise<CursorPage<MessageView>> {
    await this.assertMember(principal, chatId);
    const tenantLimits = await this.tenantLimits.get(principal.tenantId);
    const limit = Math.min(
      query.limit ?? 50,
      tenantLimits.pageMaxItems,
      500,
    );
    let cursor: { at: Date; id: string } | undefined;
    if (query.cursor) {
      if (isLegacyUuidCursor(query.cursor)) {
        const legacy = await this.prisma.message.findFirst({
          where: {
            id: query.cursor,
            tenantId: principal.tenantId,
            chatId,
          },
          select: { id: true, createdAt: true },
        });
        if (!legacy) {
          throw new BadRequestException("Invalid pagination cursor");
        }
        cursor = { at: legacy.createdAt, id: legacy.id };
      } else {
        cursor = decodeCursor(query.cursor, "message");
      }
    }
    const records = await this.prisma.message.findMany({
      where: {
        tenantId: principal.tenantId,
        chatId,
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.at } },
                {
                  createdAt: cursor.at,
                  id: { lt: cursor.id },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });

    const hasMore = records.length > limit;
    const page = records.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((message) => this.toMessageView(message)),
      nextCursor:
        hasMore && last
          ? encodeCursor("message", last.createdAt, last.id)
          : null,
    };
  }

  async sendMessage(
    principal: AuthPrincipal,
    chatId: string,
    input: SendMessageDto,
    correlationId = randomUUID(),
  ): Promise<MessageView> {
    const membership = await this.assertMember(principal, chatId);
    if (!membership.canPost) {
      throw new ForbiddenException({
        code: "POSTING_DISABLED",
        message: "Posting is disabled for this chat member.",
      });
    }
    const limits = await this.tenantLimits.get(principal.tenantId);
    if (
      input.kind !== undefined &&
      !MESSAGE_KINDS.includes(input.kind as MessageKind)
    ) {
      throw new BadRequestException("Unsupported message kind");
    }
    if (input.text !== undefined && typeof input.text !== "string") {
      throw new BadRequestException("Message text must be a string");
    }
    if ((input.text?.length ?? 0) > limits.messageMaxCharacters) {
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
    const text = input.text?.trim();
    if (kind === "TEXT" && !text) {
      throw new BadRequestException("Text message cannot be empty");
    }
    const metadata = this.toJsonInput(input.metadata ?? {});
    const clientMessageHash = this.messagePayloadHash(
      kind,
      text,
      input.replyToMessageId,
      metadata,
    );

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
        tenantId_chatId_clientMessageId: {
          tenantId: principal.tenantId,
          chatId,
          clientMessageId: input.clientMessageId,
        },
      },
    });
    if (existing) {
      return this.toIdempotentMessageView(existing, clientMessageHash);
    }
    await this.outbox.assertCapacity(
      principal.tenantId,
      limits.outboxMaxBacklog,
    );

    let created: Message;
    try {
      created = await this.prisma.$transaction(async (transaction) => {
        const message = await transaction.message.create({
          data: {
            tenantId: principal.tenantId,
            chatId,
            senderId: principal.userId,
            clientMessageId: input.clientMessageId,
            clientMessageHash,
            kind,
            text,
            replyToMessageId: input.replyToMessageId,
            metadata,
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
            tenantId_chatId_clientMessageId: {
              tenantId: principal.tenantId,
              chatId,
              clientMessageId: input.clientMessageId,
            },
          },
        });
        if (duplicate) {
          return this.toIdempotentMessageView(duplicate, clientMessageHash);
        }
      }
      throw error;
    }

    const view = this.toMessageView(created);
    const localEvent: InternalMessageCreatedEvent = { message: view };
    this.events.emit(INTERNAL_CHAT_EVENTS.MESSAGE_CREATED, localEvent);
    return view;
  }

  private toIdempotentMessageView(
    message: Message,
    clientMessageHash: string,
  ): MessageView {
    if (
      message.clientMessageHash !== null &&
      message.clientMessageHash !== clientMessageHash
    ) {
      throw new ConflictException({
        code: "IDEMPOTENCY_CONFLICT",
        message: "clientMessageId was already used with a different payload",
      });
    }
    return this.toMessageView(message);
  }

  private messagePayloadHash(
    kind: MessageKind,
    text: string | undefined,
    replyToMessageId: string | undefined,
    metadata: Prisma.InputJsonValue,
  ): string {
    const payload = {
      kind,
      text: text ?? null,
      replyToMessageId: replyToMessageId ?? null,
      metadata: this.canonicalizeJson(metadata),
    };
    return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  }

  private canonicalizeJson(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.canonicalizeJson(item));
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .sort(([left], [right]) => {
            if (left === right) return 0;
            return left < right ? -1 : 1;
          })
          .map(([key, item]) => [key, this.canonicalizeJson(item)]),
      );
    }
    return value;
  }

  async markRead(
    principal: AuthPrincipal,
    chatId: string,
    messageId: string,
    correlationId = randomUUID(),
  ): Promise<void> {
    await this.assertMember(principal, chatId);
    const limits = await this.tenantLimits.get(principal.tenantId);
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
    await this.outbox.assertCapacity(
      principal.tenantId,
      limits.outboxMaxBacklog,
    );

    const readAt = new Date();
    await this.prisma.$transaction(async (transaction) => {
      await transaction.messageRead.upsert({
        where: {
          tenantId_messageId_userId: {
            tenantId: principal.tenantId,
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
      await transaction.chatMember.updateMany({
        where: {
          tenantId: principal.tenantId,
          chatId,
          userId: principal.userId,
          OR: [
            { lastReadAt: null },
            { lastReadAt: { lt: message.createdAt } },
          ],
        },
        data: { lastReadAt: message.createdAt },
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

  private async replayChatCreation(
    principal: AuthPrincipal,
    chat: Chat,
    clientRequestHash: string,
  ): Promise<CreateChatResponse> {
    if (chat.clientRequestHash !== clientRequestHash) {
      throw new ConflictException({
        code: "IDEMPOTENCY_CONFLICT",
        message: "clientNonce was already used with a different chat payload.",
      });
    }
    return {
      chat: await this.loadChatSummary(principal, chat.id),
      deduplicated: true,
    };
  }

  private chatCreationPayloadHash(
    title: string,
    type: "GROUP" | "DIRECT" | "CHANNEL",
    memberIds: string[],
  ): string {
    return createHash("sha256")
      .update(
        JSON.stringify(["chat-create-v1", type, title, memberIds]),
        "utf8",
      )
      .digest("hex");
  }

  private async loadChatSummary(
    principal: AuthPrincipal,
    chatId: string,
  ): Promise<ChatSummary> {
    const chat = await this.prisma.chat.findFirst({
      where: {
        id: chatId,
        tenantId: principal.tenantId,
        members: { some: { userId: principal.userId } },
      },
      include: {
        members: {
          orderBy: { joinedAt: "asc" },
          take: 100,
          include: {
            user: {
              select: { id: true, displayName: true, avatarUrl: true },
            },
          },
        },
        messages: { orderBy: { createdAt: "desc" }, take: 1 },
        _count: { select: { members: true } },
      },
    });
    if (!chat) {
      throw new ConflictException({
        code: "IDEMPOTENCY_TARGET_UNAVAILABLE",
        message: "The chat created by this request is unavailable.",
      });
    }
    const unread = await this.prisma.$queryRaw<
      Array<{ unreadCount: bigint }>
    >(Prisma.sql`
      SELECT COUNT(*)::bigint AS "unreadCount"
      FROM "Message" m
      INNER JOIN "ChatMember" cm
        ON cm."chatId" = m."chatId"
        AND cm."tenantId" = m."tenantId"
        AND cm."userId" = ${principal.userId}::uuid
      WHERE m."tenantId" = ${principal.tenantId}::uuid
        AND m."chatId" = ${chatId}::uuid
        AND m."senderId" IS NOT NULL
        AND m."senderId" <> ${principal.userId}::uuid
        AND m."deletedAt" IS NULL
        AND m."createdAt" > COALESCE(cm."lastReadAt", cm."joinedAt")
    `);
    return {
      id: chat.id,
      tenantId: chat.tenantId,
      type: chat.type,
      scope: chat.scope,
      title: chat.title,
      avatarUrl: chat.avatarUrl,
      unreadCount: Number(unread[0]?.unreadCount ?? 0),
      lastMessage: chat.messages[0]
        ? this.toMessageView(chat.messages[0])
        : null,
      participants: chat.members.map((member) => ({
        userId: member.user.id,
        displayName: member.user.displayName,
        avatarUrl: member.user.avatarUrl,
        role: member.role,
        canPost: member.canPost,
      })),
      participantCount: chat._count.members,
      participantsTruncated: chat._count.members > chat.members.length,
      crmLink: this.toCrmLink(chat),
      updatedAt: chat.updatedAt.toISOString(),
    };
  }

  async assertMember(principal: AuthPrincipal, chatId: string) {
    const membership = await this.prisma.chatMember.findUnique({
      where: {
        tenantId_chatId_userId: {
          tenantId: principal.tenantId,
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
