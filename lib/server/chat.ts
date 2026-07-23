import {
  and,
  desc,
  eq,
  inArray,
  lt,
  ne,
  or,
} from "drizzle-orm";
import { getD1Binding, getDb } from "@/db";
import {
  auditLog,
  conversations,
  crmOutbox,
  members,
  messages,
  receipts,
  users,
  type Message,
  type Receipt,
  type User,
} from "@/db/schema";
import { requireConversationAccess, validateResourceId } from "./access";
import { ApiError, optionalString, requiredString } from "./http";

export type PublicUser = {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  role: User["role"];
  accountType: User["accountType"];
  status: User["status"];
  lastSeenAt: string | null;
};

export type PublicMessage = {
  id: string;
  conversationId: string;
  kind: Message["kind"];
  body: string;
  replyToId: string | null;
  status: Message["status"];
  editedAt: string | null;
  createdAt: string;
  sender: PublicUser;
  deliveryStatus: "sent" | "delivered" | "read";
  readByViewer: boolean;
};

export type PublicConversation = {
  id: string;
  kind: "direct" | "group" | "channel" | "customer";
  title: string;
  avatarUrl: string | null;
  status: "active" | "archived" | "locked";
  securityLevel: "standard" | "confidential" | "restricted";
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unreadCount: number;
  memberRole: "owner" | "admin" | "member" | "guest";
  canPost: boolean;
  crm: { entityType: string; entityId: string } | null;
  members: Array<
    PublicUser & {
      conversationRole: "owner" | "admin" | "member" | "guest";
      canPost: boolean;
    }
  >;
};

export async function loadWorkspace(viewer: User): Promise<{
  viewer: PublicUser;
  conversations: PublicConversation[];
  messagesByConversation: Record<string, PublicMessage[]>;
  cursor: string | null;
}> {
  const db = getDb();
  const accessRows = await db
    .select({
      conversation: conversations,
      membership: members,
    })
    .from(members)
    .innerJoin(
      conversations,
      and(
        eq(conversations.id, members.conversationId),
        eq(conversations.tenantId, members.tenantId),
      ),
    )
    .where(
      and(
        eq(members.tenantId, viewer.tenantId),
        eq(members.userId, viewer.id),
      ),
    )
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.createdAt));

  if (accessRows.length === 0) {
    return {
      viewer: toPublicUser(viewer),
      conversations: [],
      messagesByConversation: {},
      cursor: null,
    };
  }

  const conversationIds = accessRows.map((row) => row.conversation.id);
  const [memberRows, messageRows] = await Promise.all([
    db
      .select({ membership: members, user: users })
      .from(members)
      .innerJoin(
        users,
        and(
          eq(users.id, members.userId),
          eq(users.tenantId, members.tenantId),
        ),
      )
      .where(
        and(
          eq(members.tenantId, viewer.tenantId),
          inArray(members.conversationId, conversationIds),
        ),
      ),
    db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, viewer.tenantId),
          inArray(messages.conversationId, conversationIds),
          ne(messages.status, "deleted"),
        ),
      )
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(200),
  ]);

  const hydrated = await hydrateMessages(viewer, messageRows);
  const messagesByConversation: Record<string, PublicMessage[]> = Object.fromEntries(
    conversationIds.map((id) => [id, []]),
  );
  for (const item of hydrated) {
    messagesByConversation[item.conversationId]?.push(item);
  }
  for (const items of Object.values(messagesByConversation)) {
    items.sort(compareMessagesAscending);
  }

  const conversationMembers = new Map<
    string,
    PublicConversation["members"]
  >();
  for (const row of memberRows) {
    const list = conversationMembers.get(row.membership.conversationId) ?? [];
    list.push({
      ...toPublicUser(row.user),
      conversationRole: row.membership.role,
      canPost: row.membership.canPost,
    });
    conversationMembers.set(row.membership.conversationId, list);
  }

  const result = accessRows.map(({ conversation, membership }) => {
    const items = messagesByConversation[conversation.id] ?? [];
    const unreadCount = items.reduce(
      (count, item) =>
        count +
        Number(item.sender.id !== viewer.id && item.readByViewer === false),
      0,
    );

    return {
      id: conversation.id,
      kind: conversation.kind,
      title: conversation.title,
      avatarUrl: conversation.avatarUrl,
      status: conversation.status,
      securityLevel: conversation.securityLevel,
      lastMessageAt: conversation.lastMessageAt,
      lastMessagePreview: conversation.lastMessagePreview,
      unreadCount,
      memberRole: membership.role,
      canPost: membership.canPost,
      crm:
        conversation.crmEntityType && conversation.crmEntityId
          ? {
              entityType: conversation.crmEntityType,
              entityId: conversation.crmEntityId,
            }
          : null,
      members: conversationMembers.get(conversation.id) ?? [],
    } satisfies PublicConversation;
  });

  const newest = [...messageRows].sort(compareMessageRowsDescending)[0];
  return {
    viewer: toPublicUser(viewer),
    conversations: result,
    messagesByConversation,
    cursor: newest ? encodeMessageCursor(newest) : null,
  };
}

export async function loadConversationMessages(
  viewer: User,
  conversationId: string,
  cursor: string | null,
  requestedLimit: number,
): Promise<{
  messages: PublicMessage[];
  cursor: string | null;
}> {
  await requireConversationAccess(viewer, conversationId, "read");
  const limit = Math.min(Math.max(requestedLimit, 1), 50);
  const decodedCursor = cursor ? decodeMessageCursor(cursor) : null;
  const cursorFilter = decodedCursor
    ? or(
        lt(messages.createdAt, decodedCursor.createdAt),
        and(
          eq(messages.createdAt, decodedCursor.createdAt),
          lt(messages.id, decodedCursor.id),
        ),
      )
    : undefined;

  const rows = await getDb()
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, viewer.tenantId),
        eq(messages.conversationId, conversationId),
        ne(messages.status, "deleted"),
        cursorFilter,
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const nextCursor =
    hasMore && page.length > 0
      ? encodeMessageCursor(page[page.length - 1]!)
      : null;
  const hydrated = await hydrateMessages(viewer, page);

  return {
    messages: hydrated.sort(compareMessagesAscending),
    cursor: nextCursor,
  };
}

export async function sendMessage(
  viewer: User,
  conversationId: string,
  input: Record<string, unknown>,
  requestId: string,
): Promise<{
  message: PublicMessage;
  outboxEventId: string;
  cursor: string;
  deduplicated: boolean;
}> {
  const { conversation } = await requireConversationAccess(
    viewer,
    conversationId,
    "post",
  );
  const body = requiredString(input.text, "text", {
    min: 1,
    max: 4_000,
  });
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(body)) {
    throw new ApiError(
      400,
      "INVALID_MESSAGE_TEXT",
      "Message text contains unsupported control characters.",
    );
  }
  const clientNonce = optionalString(input.clientNonce, "clientNonce", {
    max: 100,
    pattern: /^[A-Za-z0-9._:-]{8,100}$/,
  });
  const replyToId = optionalString(input.replyToId, "replyToId", {
    max: 100,
    pattern: /^[A-Za-z0-9:_-]{1,100}$/,
  });

  if (replyToId) {
    validateResourceId(replyToId, "replyToId");
    const [replyTarget] = await getDb()
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.id, replyToId),
          eq(messages.tenantId, viewer.tenantId),
          eq(messages.conversationId, conversationId),
          ne(messages.status, "deleted"),
        ),
      )
      .limit(1);
    if (!replyTarget) {
      throw new ApiError(
        400,
        "INVALID_REPLY_TARGET",
        "The reply target does not belong to this conversation.",
      );
    }
  }

  if (clientNonce) {
    const existing = await findMessageByNonce(
      viewer,
      conversationId,
      clientNonce,
    );
    if (existing) {
      return existingMessageResult(viewer, existing);
    }
  }

  const now = new Date().toISOString();
  const messageId = `msg_${crypto.randomUUID()}`;
  const outboxEventId = `outbox_${messageId}`;
  const auditId = `audit_${crypto.randomUUID()}`;
  const messageRow = {
    id: messageId,
    tenantId: viewer.tenantId,
    conversationId,
    senderId: viewer.id,
    kind: "text" as const,
    body,
    replyToId,
    clientNonce,
    status: "visible" as const,
    createdAt: now,
  } satisfies typeof messages.$inferInsert;
  const includeContent =
    Boolean(conversation.crmEntityType && conversation.crmEntityId) &&
    conversation.securityLevel === "standard";
  const outboxPayload = {
    version: 1,
    tenantId: viewer.tenantId,
    eventId: outboxEventId,
    occurredAt: now,
    message: {
      id: messageId,
      conversationId,
      senderId: viewer.id,
      kind: "text",
      ...(includeContent ? { text: body } : {}),
    },
    crm:
      conversation.crmEntityType && conversation.crmEntityId
        ? {
            entityType: conversation.crmEntityType,
            entityId: conversation.crmEntityId,
          }
        : null,
    security: {
      level: conversation.securityLevel,
      contentIncluded: includeContent,
    },
  };

  try {
    const db = getDb();
    await db.batch([
      db.insert(messages).values(messageRow),
      db
        .update(conversations)
        .set({
          lastMessageAt: now,
          lastMessagePreview: messagePreview(body),
          updatedAt: now,
        })
        .where(
          and(
            eq(conversations.id, conversationId),
            eq(conversations.tenantId, viewer.tenantId),
          ),
        ),
      db.insert(receipts).values({
        tenantId: viewer.tenantId,
        messageId,
        userId: viewer.id,
        deliveredAt: now,
        readAt: now,
      }),
      db.insert(auditLog).values({
        id: auditId,
        tenantId: viewer.tenantId,
        actorId: viewer.id,
        action: "message.send",
        entityType: "message",
        entityId: messageId,
        conversationId,
        metadataJson: JSON.stringify({ requestId, kind: "text" }),
        occurredAt: now,
      }),
      db.insert(crmOutbox).values({
        id: outboxEventId,
        tenantId: viewer.tenantId,
        aggregateType: "conversation",
        aggregateId: conversationId,
        eventType: "chat.message.created.v1",
        payloadJson: JSON.stringify(outboxPayload),
        status: "pending",
        attempts: 0,
        availableAt: now,
        createdAt: now,
      }),
    ]);
  } catch (error) {
    if (clientNonce && isUniqueConstraintError(error)) {
      const existing = await findMessageByNonce(
        viewer,
        conversationId,
        clientNonce,
      );
      if (existing) return existingMessageResult(viewer, existing);
    }
    throw error;
  }

  const [publicMessage] = await hydrateMessages(viewer, [
    {
      ...messageRow,
      editedAt: null,
    },
  ]);
  if (!publicMessage) {
    throw new Error("Created message could not be hydrated.");
  }

  return {
    message: publicMessage,
    outboxEventId,
    cursor: encodeMessageCursor(messageRow),
    deduplicated: false,
  };
}

export async function markConversationRead(
  viewer: User,
  conversationId: string,
  messageId: string,
  requestId: string,
): Promise<{ readCount: number; cursor: string }> {
  await requireConversationAccess(viewer, conversationId, "read");
  validateResourceId(messageId, "messageId");

  const [target] = await getDb()
    .select({
      id: messages.id,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.id, messageId),
        eq(messages.tenantId, viewer.tenantId),
        eq(messages.conversationId, conversationId),
        ne(messages.status, "deleted"),
      ),
    )
    .limit(1);

  if (!target) {
    throw new ApiError(404, "MESSAGE_NOT_FOUND", "Message not found.");
  }

  const now = new Date().toISOString();
  const d1 = getD1Binding();
  const receiptWrite = d1
    .prepare(
      `INSERT INTO receipts (tenant_id, message_id, user_id, delivered_at, read_at)
       SELECT tenant_id, id, ?, ?, ?
       FROM messages
       WHERE tenant_id = ?
         AND conversation_id = ?
         AND sender_id <> ?
         AND status <> 'deleted'
         AND (created_at < ? OR (created_at = ? AND id <= ?))
       ON CONFLICT(message_id, user_id) DO UPDATE SET
         delivered_at = COALESCE(receipts.delivered_at, excluded.delivered_at),
         read_at = excluded.read_at`,
    )
    .bind(
      viewer.id,
      now,
      now,
      viewer.tenantId,
      conversationId,
      viewer.id,
      target.createdAt,
      target.createdAt,
      target.id,
    );
  const auditWrite = d1
    .prepare(
      `INSERT INTO audit_log (
         id, tenant_id, actor_id, action, entity_type, entity_id,
         conversation_id, metadata_json, occurred_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      `audit_${crypto.randomUUID()}`,
      viewer.tenantId,
      viewer.id,
      "conversation.read",
      "message",
      target.id,
      conversationId,
      JSON.stringify({ requestId }),
      now,
    );

  const [result] = await d1.batch([receiptWrite, auditWrite]);
  const readCount =
    typeof result.meta?.changes === "number" ? result.meta.changes : 0;

  return {
    readCount,
    cursor: encodeMessageCursor(target),
  };
}

async function hydrateMessages(
  viewer: User,
  rows: Message[],
): Promise<PublicMessage[]> {
  if (rows.length === 0) return [];

  const db = getDb();
  const messageIds = rows.map((row) => row.id);
  const senderIds = [...new Set(rows.map((row) => row.senderId))];
  const [senderRows, receiptRows] = await Promise.all([
    db
      .select()
      .from(users)
      .where(
        and(
          eq(users.tenantId, viewer.tenantId),
          inArray(users.id, senderIds),
        ),
      ),
    db
      .select()
      .from(receipts)
      .where(
        and(
          eq(receipts.tenantId, viewer.tenantId),
          inArray(receipts.messageId, messageIds),
        ),
      ),
  ]);
  const senderById = new Map(senderRows.map((row) => [row.id, row]));
  const receiptsByMessage = groupReceipts(receiptRows);

  return rows.map((row) => {
    const sender = senderById.get(row.senderId);
    if (!sender) {
      throw new Error(`Message sender ${row.senderId} is unavailable.`);
    }
    const messageReceipts = receiptsByMessage.get(row.id) ?? [];
    const viewerReceipt = messageReceipts.find(
      (receipt) => receipt.userId === viewer.id,
    );
    const otherReceipts = messageReceipts.filter(
      (receipt) => receipt.userId !== row.senderId,
    );
    const deliveryStatus = otherReceipts.some((receipt) => receipt.readAt)
      ? "read"
      : otherReceipts.some((receipt) => receipt.deliveredAt)
        ? "delivered"
        : "sent";

    return {
      id: row.id,
      conversationId: row.conversationId,
      kind: row.kind,
      body:
        row.status === "redacted"
          ? "Сообщение скрыто политикой безопасности"
          : row.body,
      replyToId: row.replyToId,
      status: row.status,
      editedAt: row.editedAt,
      createdAt: row.createdAt,
      sender: toPublicUser(sender),
      deliveryStatus,
      readByViewer: Boolean(viewerReceipt?.readAt) || row.senderId === viewer.id,
    };
  });
}

function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    role: user.role,
    accountType: user.accountType,
    status: user.status,
    lastSeenAt: user.lastSeenAt,
  };
}

function groupReceipts(rows: Receipt[]): Map<string, Receipt[]> {
  const result = new Map<string, Receipt[]>();
  for (const row of rows) {
    const list = result.get(row.messageId) ?? [];
    list.push(row);
    result.set(row.messageId, list);
  }
  return result;
}

async function findMessageByNonce(
  viewer: User,
  conversationId: string,
  clientNonce: string,
): Promise<Message | null> {
  const [row] = await getDb()
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, viewer.tenantId),
        eq(messages.conversationId, conversationId),
        eq(messages.senderId, viewer.id),
        eq(messages.clientNonce, clientNonce),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function existingMessageResult(
  viewer: User,
  row: Message,
): Promise<{
  message: PublicMessage;
  outboxEventId: string;
  cursor: string;
  deduplicated: boolean;
}> {
  const [publicMessage] = await hydrateMessages(viewer, [row]);
  if (!publicMessage) {
    throw new Error("Existing message could not be hydrated.");
  }
  return {
    message: publicMessage,
    outboxEventId: `outbox_${row.id}`,
    cursor: encodeMessageCursor(row),
    deduplicated: true,
  };
}

function messagePreview(value: string): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length <= 160 ? compact : `${compact.slice(0, 157)}…`;
}

function isUniqueConstraintError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.toLowerCase().includes("unique constraint");
}

function compareMessagesAscending(
  left: PublicMessage,
  right: PublicMessage,
): number {
  return (
    left.createdAt.localeCompare(right.createdAt) ||
    left.id.localeCompare(right.id)
  );
}

function compareMessageRowsDescending(
  left: Pick<Message, "createdAt" | "id">,
  right: Pick<Message, "createdAt" | "id">,
): number {
  return (
    right.createdAt.localeCompare(left.createdAt) ||
    right.id.localeCompare(left.id)
  );
}

function encodeMessageCursor(
  value: Pick<Message, "createdAt" | "id">,
): string {
  return btoa(JSON.stringify({ v: 1, at: value.createdAt, id: value.id }))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

function decodeMessageCursor(value: string): {
  createdAt: string;
  id: string;
} {
  if (value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new ApiError(400, "INVALID_CURSOR", "The message cursor is invalid.");
  }

  try {
    const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
    const padding = "=".repeat((4 - (base64.length % 4)) % 4);
    const parsed = JSON.parse(atob(`${base64}${padding}`)) as {
      v?: unknown;
      at?: unknown;
      id?: unknown;
    };
    if (
      parsed.v !== 1 ||
      typeof parsed.at !== "string" ||
      !Number.isFinite(Date.parse(parsed.at)) ||
      typeof parsed.id !== "string"
    ) {
      throw new Error("invalid cursor data");
    }
    validateResourceId(parsed.id, "cursor");
    return { createdAt: parsed.at, id: parsed.id };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "INVALID_CURSOR", "The message cursor is invalid.");
  }
}
