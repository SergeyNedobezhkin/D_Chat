import { assertMediaPrincipal } from "../media/access";
import { setTimeout as waitScan } from "node:timers/promises";
import { readable, isReadable } from "../media/clam";
import { guestAccess, isClient, lockChat } from "./client-access";
import {
  DOMAIN_EVENT_TYPES,
  MESSAGE_KINDS,
  type AddChatMemberResponse,
  type ChatParticipant,
  type ChatSummary,
  type CreateChatResponse,
  type CrmEntityLink,
  type CursorPage,
  type DeleteChatResponse,
  type MessageKind,
  type MessageView,
  type RemoveChatMemberResponse,
  type TypedDomainEvent,
} from "@d-chat/contracts";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { MediaObject } from "@prisma/client";
import { commitFlags, enforce, readFlags } from "../../feature-flags/policy";
import { MediaStorage } from "../media/storage";
import { mediaView } from "../media/view";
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
import { loadReactionAggregates } from "./reaction-aggregates";

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly events: EventEmitter2,
    private readonly config: ConfigService,
    private readonly storage: MediaStorage,
    private readonly tenantLimits: TenantLimitsService,
  ) {}

  async createChat(
    principal: AuthPrincipal,
    input: CreateChatDto,
    correlationId = randomUUID(),
  ): Promise<CreateChatResponse> {
    if (principal.roles.includes("CUSTOMER")) throw new ForbiddenException();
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
        if (input.type === "CLIENT") {
          const creator = await transaction.user.findFirst({
            where: { id: principal.userId, tenantId: principal.tenantId, status: "ACTIVE",
              tenant: { status: "ACTIVE" }, NOT: { roles: { has: "CUSTOMER" } } },
            select: { id: true },
          });
          if (!creator) throw new ForbiddenException();
        }
        const participants = memberIds.length
          ? await transaction.user.findMany({
              where: {
                tenantId: principal.tenantId,
                id: { in: memberIds },
                NOT: { roles: { has: "CUSTOMER" } },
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
            scope: input.type === "CLIENT" ? "EXTERNAL" : "INTERNAL",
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

  async addMember(
    principal: AuthPrincipal,
    chatId: string,
    userId: string,
    correlationId = randomUUID(),
  ): Promise<AddChatMemberResponse> {
    const result = await this.prisma.$transaction(async (transaction) => {
      if (principal.roles.includes("CUSTOMER")) throw new ForbiddenException();
      await lockChat(transaction, principal.tenantId, chatId);
      const access = await this.assertMember(principal, chatId, transaction);
      this.assertCanManageMembers(principal, access);
      this.assertMutableMembershipChat(access.chat);
      if (userId === principal.userId) {
        throw new ConflictException({
          code: "MEMBER_ALREADY_EXISTS",
          message: "The current user already belongs to this chat.",
        });
      }

      const target = await transaction.user.findFirst({
        where: { id: userId, tenantId: principal.tenantId, status: "ACTIVE", NOT: { roles: { has: "CUSTOMER" } } },
        select: { id: true, displayName: true, avatarUrl: true },
      });
      if (!target) {
        throw new NotFoundException({
          code: "USER_NOT_FOUND",
          message: "The requested active user is unavailable in this workspace.",
        });
      }

      const created = await transaction.chatMember.createMany({
        data: {
          tenantId: principal.tenantId,
          chatId,
          userId,
          role: "MEMBER",
          canPost: access.chat.type !== "CHANNEL",
        },
        skipDuplicates: true,
      });
      const membership = await transaction.chatMember.findUnique({
        where: {
          tenantId_chatId_userId: {
            tenantId: principal.tenantId,
            chatId,
            userId,
          },
        },
      });
      if (!membership) {
        throw new ConflictException({
          code: "MEMBERSHIP_CONCURRENT_CHANGE",
          message: "Chat membership changed concurrently; retry the request.",
        });
      }

      if (created.count === 1) {
        await transaction.chat.updateMany({
          where: { id: chatId, tenantId: principal.tenantId },
          data: { updatedAt: new Date() },
        });
        await transaction.auditLog.create({
          data: {
            tenantId: principal.tenantId,
            actorId: principal.userId,
            action: "chat.member.add",
            resourceType: "chat_member",
            resourceId: `${chatId}:${userId}`,
            metadata: this.toJsonInput({
              chatId,
              userId,
              memberRole: membership.role,
              correlationId,
            }),
          },
        });
      }

      return {
        deduplicated: created.count === 0,
        member: {
          userId: target.id,
          displayName: target.displayName,
          avatarUrl: target.avatarUrl,
          role: membership.role,
          canPost: membership.canPost,
        } satisfies ChatParticipant,
      };
    });

    return {
      chat: await this.loadChatSummary(principal, chatId),
      member: result.member,
      deduplicated: result.deduplicated,
    };
  }

  async removeMember(
    principal: AuthPrincipal,
    chatId: string,
    userId: string,
    correlationId = randomUUID(),
  ): Promise<RemoveChatMemberResponse> {
    await this.prisma.$transaction(async (transaction) => {
      if (principal.roles.includes("CUSTOMER")) throw new ForbiddenException();
      await lockChat(transaction, principal.tenantId, chatId);
      const access = await this.assertMember(principal, chatId, transaction);
      this.assertCanManageMembers(principal, access);
      this.assertMutableMembershipChat(access.chat);
      if (userId === principal.userId) {
        throw new ConflictException({
          code: "OWNER_CANNOT_LEAVE",
          message: "Transfer ownership before leaving this chat.",
        });
      }

      const membershipKey = {
        tenantId: principal.tenantId,
        chatId,
        userId,
      };
      const target = await transaction.chatMember.findUnique({
        where: { tenantId_chatId_userId: membershipKey },
      });
      if (!target) {
        throw new NotFoundException({
          code: "MEMBER_NOT_FOUND",
          message: "Chat member not found.",
        });
      }
      if (target.role === "OWNER") {
        throw new ConflictException({
          code: "OWNER_REMOVE_FORBIDDEN",
          message: "The chat owner cannot be removed.",
        });
      }

      const removed = await transaction.chatMember.deleteMany({
        where: membershipKey,
      });
      if (removed.count !== 1) {
        throw new NotFoundException({
          code: "MEMBER_NOT_FOUND",
          message: "Chat member not found.",
        });
      }
      await transaction.chat.updateMany({
        where: { id: chatId, tenantId: principal.tenantId },
        data: { updatedAt: new Date() },
      });
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "chat.member.remove",
          resourceType: "chat_member",
          resourceId: `${chatId}:${userId}`,
          metadata: this.toJsonInput({ chatId, userId, correlationId }),
        },
      });
    });

    return {
      chat: await this.loadChatSummary(principal, chatId),
      removed: true,
    };
  }

  async deleteChat(
    principal: AuthPrincipal,
    chatId: string,
    correlationId = randomUUID(),
  ): Promise<DeleteChatResponse> {
    await this.prisma.$transaction(async (transaction) => {
      if (principal.roles.includes("CUSTOMER")) throw new ForbiddenException();
      await lockChat(transaction, principal.tenantId, chatId);
      const access = await this.assertMember(principal, chatId, transaction);
      if (
        access.role === "GUEST" ||
        (access.role !== "OWNER" &&
        !principal.roles.some((role) => role === "OWNER" || role === "ADMIN"))
      ) {
        throw new ForbiddenException({
          code: "CHAT_DELETE_FORBIDDEN",
          message: "Only the chat owner or a workspace administrator can delete it.",
        });
      }

      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "chat.delete",
          resourceType: "chat",
          resourceId: chatId,
          metadata: this.toJsonInput({
            chatId,
            type: access.chat.type,
            title: access.chat.title,
            correlationId,
          }),
        },
      });
      // Edge cascades chat invitations; make that behavior explicit and atomic.
      await transaction.invitation.deleteMany({
        where: { tenantId: principal.tenantId, chatId },
      });
      const deleted = await transaction.chat.deleteMany({
        where: { id: chatId, tenantId: principal.tenantId },
      });
      if (deleted.count !== 1) {
        throw new NotFoundException({
          code: "CHAT_NOT_FOUND",
          message: "Chat not found.",
        });
      }
    });
    return { chatId, deleted: true };
  }

  private assertCanManageMembers(
    principal: AuthPrincipal,
    membership: Pick<ChatParticipant, "role">,
  ): void {
    if (
      membership.role === "GUEST" ||
      (membership.role !== "OWNER" &&
      membership.role !== "ADMIN" &&
      !principal.roles.some((role) => role === "OWNER" || role === "ADMIN"))
    ) {
      throw new ForbiddenException({
        code: "MEMBERSHIP_FORBIDDEN",
        message: "You cannot manage participants in this chat.",
      });
    }
  }

  private assertMutableMembershipChat(
    chat: Pick<Chat, "type" | "scope">,
  ): void {
    if (isClient(chat)) return;
    if (chat.type === "DIRECT") {
      throw new ConflictException({
        code: "DIRECT_MEMBERSHIP_FIXED",
        message: "Direct chat membership cannot be changed.",
      });
    }
    if (
      chat.scope !== "INTERNAL" ||
      (chat.type !== "GROUP" && chat.type !== "CHANNEL")
    ) {
      throw new ConflictException({
        code: "CHAT_MEMBERSHIP_UNSUPPORTED",
        message: "Only groups, channels and client chats support participant management.",
      });
    }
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

  async getChat(
    principal: AuthPrincipal,
    chatId: string,
  ): Promise<ChatSummary> {
    await this.assertMember(principal, chatId);
    return this.loadChatSummary(principal, chatId);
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
        members: { some: { userId: principal.userId, ...guestAccess(principal) } },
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
          include: { media: true },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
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
    const reactionAggregates = await loadReactionAggregates(
      this.prisma,
      principal,
      records.flatMap((chat) =>
        chat.messages[0] ? [chat.messages[0].id] : [],
      ),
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
            ? this.toMessageView(
                chat.messages[0],
                reactionAggregates.get(chat.messages[0].id) ?? [],
              )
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
          crmLink: principal.roles.includes("CUSTOMER") ? null : this.toCrmLink(chat),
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
      include: { replyTo: true, media: true },
    });

    const hasMore = records.length > limit;
    const page = records.slice(0, limit);
    const last = page[page.length - 1];
    const reactionAggregates = await loadReactionAggregates(
      this.prisma,
      principal,
      page.map((message) => message.id),
    );
    return {
      items: page.map((message) =>
        this.toMessageView(
          message,
          reactionAggregates.get(message.id) ?? [],
        ),
      ),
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
    if (
      input.metadata !== undefined &&
      (typeof input.metadata !== "object" ||
        input.metadata === null ||
        Array.isArray(input.metadata))
    ) {
      throw new BadRequestException("Message metadata must be an object");
    }

    const forwarding = Boolean(input.forwardedFromMessageId);
    const policy = forwarding || input.kind === "VOICE" || input.kind === "VIDEO"
      ? (await readFlags(this.prisma, this.config, principal.tenantId)).effective : null;
    if (policy) enforce(policy, input.kind ?? "TEXT", forwarding);

    let forwardedSource: Message | null = null;
    if (input.forwardedFromMessageId) {
      forwardedSource = await this.prisma.message.findFirst({
        where: {
          id: input.forwardedFromMessageId,
          tenantId: principal.tenantId,
          deletedAt: null,
        },
      });
      if (!forwardedSource) {
        throw new NotFoundException({
          code: "FORWARD_SOURCE_NOT_FOUND",
          message: "Forwarded message is unavailable.",
        });
      }
      const source = await this.assertMember(principal, forwardedSource.chatId);
      if (forwardedSource.chatId !== chatId) this.checkCopy(source.chat, membership.chat);
    }

    const kind: MessageKind = input.kind ?? forwardedSource?.kind ?? "TEXT";
    const mediaId = input.mediaId ?? forwardedSource?.mediaId ?? undefined;
    const copying = forwardedSource?.mediaId && forwardedSource.chatId !== chatId ? forwardedSource : null;
    if (copying && (!input.copyMedia || input.mediaId)) {
      throw new ConflictException({ code: "MEDIA_FORWARD_REQUIRES_COPY", message: "Media must be copied." });
    }
    const purpose = kind === "VIDEO" ? "VIDEO_MESSAGE" : kind === "VOICE" ? "VOICE" : kind === "FILE" ? "ATTACHMENT" : null;
    if (Boolean(mediaId) !== Boolean(purpose) ||
        (forwardedSource && (mediaId ?? null) !== forwardedSource.mediaId)) {
      throw new BadRequestException("INVALID_MEDIA");
    }
    if (policy) enforce(policy, kind, forwarding);
    if (forwardedSource && kind === "SYSTEM") {
      throw new BadRequestException({
        code: "INVALID_MESSAGE_KIND",
        message: "System messages cannot be forwarded by users.",
      });
    }
    const text = (input.text ?? forwardedSource?.text)?.trim();
    if ((text?.length ?? 0) > limits.messageMaxCharacters) {
      throw new BadRequestException("Message text is too long");
    }
    if (kind === "TEXT" && !text) {
      throw new BadRequestException("Text message cannot be empty");
    }
    const metadata = this.toJsonInput(input.metadata ?? {});
    const clientMessageHash = this.messagePayloadHash(
      kind,
      text,
      input.replyToMessageId,
      input.forwardedFromMessageId,
      metadata,
      mediaId,
    );

    if (input.replyToMessageId) {
      const replyExists = await this.prisma.message.count({
        where: {
          id: input.replyToMessageId,
          tenantId: principal.tenantId,
          chatId,
          deletedAt: null,
        },
      });
      if (!replyExists) {
        throw new BadRequestException("Reply target is unavailable");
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
      include: { replyTo: true, media: true },
    });
    if (existing) {
      return await this.toIdempotentMessageView(
        principal,
        existing,
        clientMessageHash,
      );
    }
    await this.outbox.assertCapacity(
      principal.tenantId,
      limits.outboxMaxBacklog,
    );

    const copy = copying && mediaId ? await this.prepareCopy(principal, copying, mediaId, membership.chat) : null;
    let created: Message & { replyTo: Message | null };
    try {
      created = await this.prisma.$transaction(async (transaction) => {
        if (mediaId) await assertMediaPrincipal(transaction, principal);
        if (policy) enforce(await commitFlags(transaction, this.config, principal.tenantId), kind, forwarding);
        if (isClient(membership.chat)) await lockChat(transaction, principal.tenantId, chatId);
        if (!mediaId) {
          const target = await this.assertMember(principal, chatId, transaction);
          if (!target.canPost) throw new ForbiddenException();
          if (forwardedSource && forwardedSource.chatId !== chatId) {
            const source = await this.assertMember(principal, forwardedSource.chatId, transaction);
            this.checkCopy(source.chat, target.chat);
          }
        }
        if (copy && copying) {
          const source = await this.assertMember(principal, copying.chatId, transaction);
          const target = await this.assertMember(principal, chatId, transaction);
          this.checkCopy(source.chat, target.chat);
          if (!target.canPost) throw new ForbiddenException();
          const visible = await transaction.message.findFirst({
            where: { id: copying.id, tenantId: principal.tenantId, deletedAt: null, mediaId,
              media: { is: { ...readable, purpose: copy.purpose } } },
          });
          if (!visible || copy.purpose !== purpose) throw new BadRequestException("INVALID_MEDIA");
          const released = await transaction.mediaObject.updateMany({
            where: { id: copy.id, ...readable, copyUntil: { gt: new Date() } },
            data: { copyUntil: null },
          });
          if (!released.count) throw new BadRequestException("INVALID_MEDIA");
          await transaction.auditLog.create({data: {tenantId: principal.tenantId, actorId: principal.userId,
            action: "media.copy", resourceType: "media", resourceId: copy.id, metadata: { chatId, sourceMessageId: copying.id } }});
        } else if (mediaId) {
          await transaction.$queryRaw`SELECT id FROM "MediaObject"
            WHERE "tenantId" = ${principal.tenantId}::uuid AND id = ${mediaId}::uuid FOR UPDATE`;
          const file = await transaction.mediaObject.findFirst({
            where: { id: mediaId, tenantId: principal.tenantId, chatId, ...readable,
              OR: [
                { uploaderId: principal.userId, messages: { none: {} } },
                { messages: { some: { deletedAt: null } } },
              ] },
          });
          if (!file || file.purpose !== purpose) throw new BadRequestException("INVALID_MEDIA");
          if (!(await this.assertMember(principal, chatId, transaction)).canPost) throw new ForbiddenException();
        }
        const message = await transaction.message.create({
          data: {
            tenantId: principal.tenantId,
            chatId,
            senderId: principal.userId,
            clientMessageId: input.clientMessageId,
            clientMessageHash,
            mediaId: copy?.id ?? mediaId,
            kind,
            text,
            replyToMessageId: input.replyToMessageId,
            forwardedFromMessageId: input.forwardedFromMessageId,
            metadata,
          },
          include: { replyTo: true, media: true },
        });
        await transaction.chat.update({
          where: { id: chatId },
          data: { updatedAt: message.createdAt },
        });

        await transaction.pushIntent.create({
          data: { tenantId: principal.tenantId, messageId: message.id },
        });
        const view = this.toMessageView(message);
        const crmLink = this.toCrmLink(membership.chat);
        const contentIncluded =
          crmLink === null || membership.chat.crmContentSyncEnabled;
        const eventMessage: MessageView = contentIncluded
          ? view
          : {
              ...view,
              media: undefined,
              text: null,
              replyTo: view.replyTo
                ? { ...view.replyTo, text: null }
                : view.replyTo,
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
              forwardedFromMessageId: input.forwardedFromMessageId ?? null,
              correlationId,
            }),
          },
        });
        return message;
      });
    } catch (error) {
      if (copy) await this.discardCopy(copy.id);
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
          include: { replyTo: true, media: true },
        });
        if (duplicate) {
          return await this.toIdempotentMessageView(
            principal,
            duplicate,
            clientMessageHash,
          );
        }
      }
      throw error;
    }

    const view = this.toMessageView(created);
    const localEvent: InternalMessageCreatedEvent = { message: view };
    this.events.emit(INTERNAL_CHAT_EVENTS.MESSAGE_CREATED, localEvent);
    return view;
  }

  private checkCopy(source: Chat, target: Chat) {
    if (source.type === "CLIENT" || target.type === "CLIENT" || source.scope !== "INTERNAL" || target.scope !== "INTERNAL" ||
        source.historyExportDisabled || target.historyExportDisabled) {
      throw new ForbiddenException({ code: "FORWARD_FORBIDDEN", message: "Media forwarding is disabled." });
    }
  }

  private async discardCopy(id: string) {
    await this.prisma.mediaObject.updateMany({
      where: { id, copyUntil: { not: null }, status: "AVAILABLE" },
      data: { status: "DELETED", deletedAt: new Date() },
    });
  }

  private async prepareCopy(principal: AuthPrincipal, message: Message, mediaId: string, target: Chat) {
    const { tenantId, userId: uploaderId } = principal;
    const source = await this.assertMember(principal, message.chatId);
    this.checkCopy(source.chat, target);
    const file = await this.prisma.mediaObject.findFirst({
      where: { id: mediaId, tenantId, chatId: message.chatId, ...readable },
    });
    if (!file) throw new NotFoundException("MEDIA_NOT_FOUND");
    const id = randomUUID();
    const objectKey = "tenants/" + tenantId + "/conversations/" + target.id + "/" + id;
    try {
      await this.storage.copy(file.objectKey, objectKey);
      const { fileName, size, durationMs, mimeType, purpose } = file;
      const copy = await this.prisma.mediaObject.create({ data: {
        tenantId, id, chatId: target.id, uploaderId, objectKey, fileName, size, durationMs, mimeType, purpose,
        copyUntil: new Date(Date.now() + 60000),
      } });
      for (let attempt = 0; attempt < 80; attempt++) {
        await waitScan(150);
        const row = await this.prisma.mediaObject.findUnique({ where: { id }, select: { scanStatus: true, status: true } });
        if (row?.status !== "AVAILABLE") break;
        if (row.scanStatus === "CLEAN") return copy;
        if (row.scanStatus !== "PENDING") break;
      }
      throw new ConflictException("MEDIA_COPY_UNAVAILABLE");
    } catch (error) {
      await this.storage.compensate(objectKey);
      await this.discardCopy(id);
      throw error;
    }
  }

  private async toIdempotentMessageView(
    principal: AuthPrincipal,
    message: Message & { media?: MediaObject | null; replyTo?: Message | null },
    clientMessageHash: string,
  ): Promise<MessageView> {
    if (
      message.clientMessageHash !== null &&
      message.clientMessageHash !== clientMessageHash
    ) {
      throw new ConflictException({
        code: "IDEMPOTENCY_CONFLICT",
        message: "clientMessageId was already used with a different payload",
      });
    }
    const reactionAggregates = await loadReactionAggregates(
      this.prisma,
      principal,
      [message.id],
    );
    return this.toMessageView(
      message,
      reactionAggregates.get(message.id) ?? [],
    );
  }

  private messagePayloadHash(
    kind: MessageKind,
    text: string | undefined,
    replyToMessageId: string | undefined,
    forwardedFromMessageId: string | undefined,
    metadata: Prisma.InputJsonValue,
    mediaId?: string,
  ): string {
    const payload = {
      mediaId,
      kind,
      text: text ?? null,
      replyToMessageId: replyToMessageId ?? null,
      forwardedFromMessageId: forwardedFromMessageId ?? null,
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
      if (principal.roles.includes("CUSTOMER")) {
        await lockChat(transaction, principal.tenantId, chatId);
        await this.assertMember(principal, chatId, transaction);
      }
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
    type: "GROUP" | "DIRECT" | "CHANNEL" | "CLIENT",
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
        members: { some: { userId: principal.userId, ...guestAccess(principal) } },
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
        messages: { include: { media: true }, orderBy: { createdAt: "desc" }, take: 1 },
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
    const reactionAggregates = await loadReactionAggregates(
      this.prisma,
      principal,
      chat.messages[0] ? [chat.messages[0].id] : [],
    );
    return {
      id: chat.id,
      tenantId: chat.tenantId,
      type: chat.type,
      scope: chat.scope,
      title: chat.title,
      avatarUrl: chat.avatarUrl,
      unreadCount: Number(unread[0]?.unreadCount ?? 0),
      lastMessage: chat.messages[0]
        ? this.toMessageView(
            chat.messages[0],
            reactionAggregates.get(chat.messages[0].id) ?? [],
          )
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
      crmLink: principal.roles.includes("CUSTOMER") ? null : this.toCrmLink(chat),
      updatedAt: chat.updatedAt.toISOString(),
    };
  }

  async assertMember(
    principal: AuthPrincipal,
    chatId: string,
    client: Pick<Prisma.TransactionClient, "chatMember"> = this.prisma,
  ) {
    const membership = await client.chatMember.findUnique({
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
      (principal.roles.includes("CUSTOMER") && (membership.role !== "GUEST" || !isClient(membership.chat))) ||
      membership.chat.tenantId !== principal.tenantId
    ) {
      throw new ForbiddenException("Chat membership required");
    }
    return membership;
  }

  private toMessageView(
    message: Message & { media?: MediaObject | null; replyTo?: Message | null },
    reactions: MessageView["reactions"] = [],
  ): MessageView {
    return {
      id: message.id,
      tenantId: message.tenantId,
      chatId: message.chatId,
      senderId: message.senderId,
      clientMessageId: message.clientMessageId,
      kind: message.kind,
      ...(isReadable(message.media) && !message.deletedAt
        ? { media: mediaView(message.media, this.config.getOrThrow<string>("API_PREFIX")) } : {}),
      text: message.text,
      replyToMessageId: message.replyToMessageId,
      ...(message.replyTo !== undefined
        ? {
            replyTo: message.replyTo
              ? {
                  id: message.replyTo.id,
                  senderId: message.replyTo.senderId,
                  kind: message.replyTo.kind,
                  text: message.replyTo.text,
                  deletedAt: message.replyTo.deletedAt?.toISOString() ?? null,
                }
              : null,
          }
        : {}),
      forwardedFromMessageId: message.forwardedFromMessageId,
      metadata: this.toJsonObject(message.metadata),
      reactions,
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
