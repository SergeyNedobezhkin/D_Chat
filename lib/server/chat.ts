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
  mediaObjects,
  members,
  messages,
  notificationOutbox,
  receipts,
  users,
  type Member,
  type Message,
  type User,
} from "@/db/schema";
import { requireConversationAccess, validateResourceId } from "./access";
import { ApiError, optionalString, requiredString } from "./http";
import { isFeatureEnabled, requireFeatureEnabled } from "./feature-access";
import {
  loadPublicMedia,
  type PublicMedia,
} from "./media";

export type PublicUser = {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  jobTitle: string | null;
  presenceState: User["presenceState"];
  statusEmoji: string | null;
  statusText: string | null;
  statusExpiresAt: string | null;
  accentColor: User["accentColor"];
  profileBadge: User["profileBadge"];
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
  forwardedFromId: string | null;
  media: PublicMedia | null;
  status: Message["status"];
  editedAt: string | null;
  createdAt: string;
  sender: PublicUser;
  deliveryStatus: "sent" | "delivered" | "read";
  readByViewer: boolean;
  reactions: Array<{
    emoji: string;
    count: number;
    mine: boolean;
  }>;
};

export type PublicConversation = {
  id: string;
  kind: "direct" | "group" | "channel" | "customer";
  roomType: "chat" | "meeting";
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

const WORKSPACE_CONVERSATION_LIMIT = 50;
const PREVIEWED_CONVERSATION_LIMIT = 6;
const MESSAGE_PREVIEW_LIMIT = 30;
const MEMBER_PREVIEW_LIMIT = 24;

export async function loadWorkspace(
  viewer: User,
  pinnedConversationIds: string[] = [],
): Promise<{
  viewer: PublicUser;
  conversations: PublicConversation[];
  messagesByConversation: Record<string, PublicMessage[]>;
  cursor: string | null;
  conversationPage: {
    limit: number;
    hasMore: boolean;
    previewMessageLimit: number;
    memberPreviewLimit: number;
    previewedConversationIds: string[];
  };
}> {
  const db = getDb();
  const accessWindow = await db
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
        eq(conversations.status, "active"),
      ),
    )
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.createdAt))
    .limit(WORKSPACE_CONVERSATION_LIMIT + 1);
  const hasMoreConversations =
    accessWindow.length > WORKSPACE_CONVERSATION_LIMIT;
  const recentAccessRows = accessWindow.slice(0, WORKSPACE_CONVERSATION_LIMIT);
  const recentConversationIds = new Set(
    recentAccessRows.map((row) => row.conversation.id),
  );
  const missingPinnedConversationIds = pinnedConversationIds.filter(
    (conversationId) => !recentConversationIds.has(conversationId),
  );
  const missingPinnedRows = missingPinnedConversationIds.length
    ? await db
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
            eq(conversations.status, "active"),
            inArray(conversations.id, missingPinnedConversationIds),
          ),
        )
        .limit(missingPinnedConversationIds.length)
    : [];
  const missingPinnedRowById = new Map(
    missingPinnedRows.map((row) => [row.conversation.id, row]),
  );
  const accessRows = [
    ...recentAccessRows,
    ...missingPinnedConversationIds
      .map((conversationId) => missingPinnedRowById.get(conversationId))
      .filter((row): row is (typeof missingPinnedRows)[number] => Boolean(row)),
  ];

  if (accessRows.length === 0) {
    return {
      viewer: toPublicUser(viewer),
      conversations: [],
      messagesByConversation: {},
      cursor: null,
      conversationPage: {
        limit: WORKSPACE_CONVERSATION_LIMIT,
        hasMore: false,
        previewMessageLimit: MESSAGE_PREVIEW_LIMIT,
        memberPreviewLimit: MEMBER_PREVIEW_LIMIT,
        previewedConversationIds: [],
      },
    };
  }

  const conversationIds = accessRows.map((row) => row.conversation.id);
  const previewedConversationIds = conversationIds.slice(
    0,
    PREVIEWED_CONVERSATION_LIMIT,
  );
  const [memberRows, messageRows] = await Promise.all([
    loadBoundedConversationMembers(viewer, conversationIds),
    loadBoundedWorkspaceMessages(viewer, previewedConversationIds),
  ]);
  const unreadByConversation = await loadUnreadCounts(
    viewer,
    conversationIds,
  );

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
    const list = conversationMembers.get(row.conversationId) ?? [];
    list.push({
      ...toPublicUser(row.user),
      conversationRole: row.conversationRole,
      canPost: row.canPost,
    });
    conversationMembers.set(row.conversationId, list);
  }

  const result = accessRows.map(({ conversation, membership }) => {
    return {
      id: conversation.id,
      kind: conversation.kind,
      roomType: conversation.roomType,
      title: conversation.title,
      avatarUrl: conversation.avatarUrl,
      status: conversation.status,
      securityLevel: conversation.securityLevel,
      lastMessageAt: conversation.lastMessageAt,
      lastMessagePreview: conversation.lastMessagePreview,
      unreadCount: unreadByConversation.get(conversation.id) ?? 0,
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
    conversationPage: {
      limit: WORKSPACE_CONVERSATION_LIMIT,
      hasMore: hasMoreConversations,
      previewMessageLimit: MESSAGE_PREVIEW_LIMIT,
      memberPreviewLimit: MEMBER_PREVIEW_LIMIT,
      previewedConversationIds,
    },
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
  outboxEventId: string | null;
  cursor: string;
  deduplicated: boolean;
}> {
  const { conversation } = await requireConversationAccess(
    viewer,
    conversationId,
    "post",
  );
  const requestedKind = parseMessageKind(input.kind);
  const replyToId = parseAliasedId(
    input.replyToId,
    input.replyToMessageId,
    "replyToId",
  );
  const forwardedFromId = parseAliasedId(
    input.forwardedFromId,
    input.forwardedMessageId,
    "forwardedFromId",
  );
  let forwardedSource: Message | null = null;
  if (forwardedFromId) {
    await requireFeatureEnabled(viewer.tenantId, "message_forwarding");
    [forwardedSource = null] = await getDb()
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.id, forwardedFromId),
          eq(messages.tenantId, viewer.tenantId),
          inArray(messages.status, ["visible", "edited"]),
        ),
      )
      .limit(1);
    if (!forwardedSource) {
      throw new ApiError(
        404,
        "FORWARD_SOURCE_NOT_FOUND",
        "Forwarded message is unavailable.",
      );
    }
    const sourceAccess = await requireConversationAccess(
      viewer,
      forwardedSource.conversationId,
      "read",
    );
    if (
      forwardedSource.conversationId !== conversationId &&
      (sourceAccess.conversation.securityLevel !== "standard" ||
        conversation.securityLevel !== "standard")
    ) {
      throw new ApiError(
        403,
        "FORWARD_FORBIDDEN",
        "Messages from protected conversations cannot be forwarded across chats.",
      );
    }
    if (
      forwardedSource.mediaId &&
      forwardedSource.conversationId !== conversationId
    ) {
      throw new ApiError(
        409,
        "MEDIA_FORWARD_REQUIRES_COPY",
        "Media must be uploaded to the destination conversation before forwarding.",
      );
    }
  }
  const kind = requestedKind ?? forwardedSource?.kind ?? "text";
  if (kind === "system") {
    throw new ApiError(
      400,
      "INVALID_MESSAGE_KIND",
      "System messages cannot be posted by users.",
    );
  }
  if (kind === "voice") {
    await requireFeatureEnabled(viewer.tenantId, "voice_messages");
  } else if (kind === "video") {
    await requireFeatureEnabled(viewer.tenantId, "video_messages");
  }
  const rawText = input.text;
  let body =
    rawText === undefined || rawText === null
      ? (forwardedSource?.body ?? "")
      : requiredString(rawText, "text", { min: 0, max: 4_000 });
  if (!body && kind === "text") {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      "text must contain between 1 and 4000 characters.",
    );
  }
  if (!body) body = mediaFallback(kind);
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
  const mediaId =
    parseAliasedId(input.mediaId, undefined, "mediaId") ??
    forwardedSource?.mediaId ??
    null;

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

  if (kind === "text" && mediaId) {
    throw new ApiError(
      400,
      "INVALID_MEDIA_MESSAGE",
      "Text messages cannot reference media.",
    );
  }
  if (kind !== "text" && !mediaId) {
    throw new ApiError(
      400,
      "MEDIA_REQUIRED",
      `${kind} messages require mediaId.`,
    );
  }
  if (mediaId) {
    const [media] = await getDb()
      .select()
      .from(mediaObjects)
      .where(
        and(
          eq(mediaObjects.id, mediaId),
          eq(mediaObjects.tenantId, viewer.tenantId),
          eq(mediaObjects.conversationId, conversationId),
          eq(mediaObjects.status, "available"),
        ),
      )
      .limit(1);
    if (!media || !mediaMatchesKind(media.purpose, kind)) {
      throw new ApiError(
        400,
        "INVALID_MEDIA",
        "mediaId is unavailable or does not match the message kind.",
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

  const crmSyncEnabled = await isFeatureEnabled(viewer.tenantId, "crm_sync");
  const notificationRecipients = await getDb()
    .select({ userId: members.userId })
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
        eq(members.conversationId, conversationId),
        ne(members.userId, viewer.id),
        eq(users.status, "active"),
      ),
    );
  const now = new Date().toISOString();
  const messageId = `msg_${crypto.randomUUID()}`;
  const outboxEventId = crmSyncEnabled ? `outbox_${messageId}` : null;
  const auditId = `audit_${crypto.randomUUID()}`;
  const notificationRows = notificationRecipients.map(({ userId }) => ({
    id: `notification_${crypto.randomUUID()}`,
    tenantId: viewer.tenantId,
    recipientUserId: userId,
    conversationId,
    actorUserId: viewer.id,
    eventKind: "message" as const,
    entityId: messageId,
    status: "pending" as const,
    attempts: 0,
    availableAt: now,
    createdAt: now,
    updatedAt: now,
  })) satisfies (typeof notificationOutbox.$inferInsert)[];
  const messageRow = {
    id: messageId,
    tenantId: viewer.tenantId,
    conversationId,
    senderId: viewer.id,
    kind,
    body,
    replyToId,
    forwardedFromId,
    mediaId,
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
      kind,
      mediaId,
      forwardedFromId,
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
        metadataJson: JSON.stringify({
          requestId,
          kind,
          replyToId,
          forwardedFromId,
          mediaId,
        }),
        occurredAt: now,
      }),
      ...(notificationRows.length
        ? [db.insert(notificationOutbox).values(notificationRows)]
        : []),
      ...(outboxEventId
        ? [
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
          ]
        : []),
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

async function loadBoundedConversationMembers(
  viewer: User,
  conversationIds: string[],
): Promise<
  Array<{
    conversationId: string;
    conversationRole: Member["role"];
    canPost: boolean;
    user: Pick<
      User,
      | "id"
      | "displayName"
      | "avatarUrl"
      | "jobTitle"
      | "presenceState"
      | "statusEmoji"
      | "statusText"
      | "statusExpiresAt"
      | "accentColor"
      | "profileBadge"
      | "role"
      | "accountType"
      | "status"
      | "lastSeenAt"
    >;
  }>
> {
  if (conversationIds.length === 0) return [];

  const placeholders = conversationIds.map(() => "?").join(", ");
  const result = await getD1Binding()
    .prepare(
      `WITH ranked_members AS (
         SELECT
           m.*,
           ROW_NUMBER() OVER (
             PARTITION BY m.conversation_id
             ORDER BY
               CASE m.role
                 WHEN 'owner' THEN 0
                 WHEN 'admin' THEN 1
                 WHEN 'member' THEN 2
                 ELSE 3
               END,
               m.joined_at,
               m.user_id
           ) AS member_rank
         FROM members AS m
         WHERE m.tenant_id = ?
           AND m.conversation_id IN (${placeholders})
       )
       SELECT
         rm.conversation_id AS conversationId,
         rm.role AS conversationRole,
         rm.can_post AS canPost,
         u.id AS userId,
         u.display_name AS displayName,
         u.avatar_url AS avatarUrl,
         u.job_title AS jobTitle,
         u.presence_state AS presenceState,
         u.status_emoji AS statusEmoji,
         u.status_text AS statusText,
         u.status_expires_at AS statusExpiresAt,
         u.accent_color AS accentColor,
         u.profile_badge AS profileBadge,
         u.role AS userRole,
         u.account_type AS accountType,
         u.status AS userStatus,
         u.last_seen_at AS lastSeenAt
       FROM ranked_members AS rm
       INNER JOIN users AS u
         ON u.tenant_id = rm.tenant_id
        AND u.id = rm.user_id
       WHERE rm.member_rank <= ?`,
    )
    .bind(viewer.tenantId, ...conversationIds, MEMBER_PREVIEW_LIMIT)
    .all<{
      conversationId: string;
      conversationRole: Member["role"];
      canPost: number;
      userId: string;
      displayName: string;
      avatarUrl: string | null;
      jobTitle: string | null;
      presenceState: User["presenceState"];
      statusEmoji: string | null;
      statusText: string | null;
      statusExpiresAt: string | null;
      accentColor: User["accentColor"];
      profileBadge: User["profileBadge"];
      userRole: User["role"];
      accountType: User["accountType"];
      userStatus: User["status"];
      lastSeenAt: string | null;
    }>();

  return result.results.map((row) => ({
    conversationId: row.conversationId,
    conversationRole: row.conversationRole,
    canPost: Boolean(row.canPost),
    user: {
      id: row.userId,
      displayName: row.displayName,
      avatarUrl: row.avatarUrl,
      jobTitle: row.jobTitle,
      presenceState: row.presenceState,
      statusEmoji: row.statusEmoji,
      statusText: row.statusText,
      statusExpiresAt: row.statusExpiresAt,
      accentColor: row.accentColor,
      profileBadge: row.profileBadge,
      role: row.userRole,
      accountType: row.accountType,
      status: row.userStatus,
      lastSeenAt: row.lastSeenAt,
    },
  }));
}

async function loadBoundedWorkspaceMessages(
  viewer: User,
  conversationIds: string[],
): Promise<Message[]> {
  if (conversationIds.length === 0) return [];

  const placeholders = conversationIds.map(() => "?").join(", ");
  const result = await getD1Binding()
    .prepare(
      `WITH ranked_messages AS (
         SELECT
           id,
           tenant_id,
           conversation_id,
           sender_id,
           kind,
            body,
            reply_to_id,
            forwarded_from_id,
            media_id,
            client_nonce,
           status,
           edited_at,
           created_at,
           ROW_NUMBER() OVER (
             PARTITION BY conversation_id
             ORDER BY created_at DESC, id DESC
           ) AS message_rank
         FROM messages
         WHERE tenant_id = ?
           AND conversation_id IN (${placeholders})
           AND status <> 'deleted'
       )
       SELECT
         id,
         tenant_id AS tenantId,
         conversation_id AS conversationId,
         sender_id AS senderId,
         kind,
          body,
          reply_to_id AS replyToId,
          forwarded_from_id AS forwardedFromId,
          media_id AS mediaId,
          client_nonce AS clientNonce,
         status,
         edited_at AS editedAt,
         created_at AS createdAt
       FROM ranked_messages
       WHERE message_rank <= ?
       ORDER BY created_at DESC, id DESC`,
    )
    .bind(
      viewer.tenantId,
      ...conversationIds,
      MESSAGE_PREVIEW_LIMIT,
    )
    .all<Message>();

  return result.results;
}

async function loadUnreadCounts(
  viewer: User,
  conversationIds: string[],
): Promise<Map<string, number>> {
  if (conversationIds.length === 0) return new Map();

  const placeholders = conversationIds.map(() => "?").join(", ");
  const result = await getD1Binding()
    .prepare(
      `SELECT
         m.conversation_id AS conversationId,
         COUNT(*) AS unreadCount
       FROM messages AS m
       WHERE m.tenant_id = ?
         AND m.conversation_id IN (${placeholders})
         AND m.sender_id <> ?
         AND m.status <> 'deleted'
         AND NOT EXISTS (
           SELECT 1
           FROM receipts AS r
           WHERE r.tenant_id = m.tenant_id
             AND r.message_id = m.id
             AND r.user_id = ?
             AND r.read_at IS NOT NULL
         )
       GROUP BY m.conversation_id`,
    )
    .bind(
      viewer.tenantId,
      ...conversationIds,
      viewer.id,
      viewer.id,
    )
    .all<{ conversationId: string; unreadCount: number }>();

  return new Map(
    result.results.map((row) => [
      row.conversationId,
      Number(row.unreadCount),
    ]),
  );
}

async function loadReceiptStates(
  viewer: User,
  messageIds: string[],
): Promise<
  Array<{
    messageId: string;
    viewerRead: number;
    othersRead: number;
    othersDelivered: number;
  }>
> {
  if (messageIds.length === 0) return [];

  const placeholders = messageIds.map(() => "?").join(", ");
  const result = await getD1Binding()
    .prepare(
      `SELECT
         r.message_id AS messageId,
         MAX(
           CASE
             WHEN r.user_id = ? AND r.read_at IS NOT NULL THEN 1
             ELSE 0
           END
         ) AS viewerRead,
         MAX(
           CASE
             WHEN r.user_id <> m.sender_id AND r.read_at IS NOT NULL THEN 1
             ELSE 0
           END
         ) AS othersRead,
         MAX(
           CASE
             WHEN r.user_id <> m.sender_id AND r.delivered_at IS NOT NULL THEN 1
             ELSE 0
           END
         ) AS othersDelivered
       FROM receipts AS r
       INNER JOIN messages AS m
         ON m.tenant_id = r.tenant_id
        AND m.id = r.message_id
       WHERE r.tenant_id = ?
         AND r.message_id IN (${placeholders})
       GROUP BY r.message_id`,
    )
    .bind(viewer.id, viewer.tenantId, ...messageIds)
    .all<{
      messageId: string;
      viewerRead: number;
      othersRead: number;
      othersDelivered: number;
    }>();

  return result.results;
}

async function loadReactionAggregates(
  viewer: User,
  messageIds: string[],
): Promise<
  Array<{
    messageId: string;
    emoji: string;
    count: number;
    mine: number;
  }>
> {
  if (messageIds.length === 0) return [];

  const placeholders = messageIds.map(() => "?").join(", ");
  const result = await getD1Binding()
    .prepare(
      `SELECT
         message_id AS messageId,
         emoji,
         COUNT(*) AS count,
         MAX(CASE WHEN user_id = ? THEN 1 ELSE 0 END) AS mine
       FROM message_reactions
       WHERE tenant_id = ?
         AND message_id IN (${placeholders})
       GROUP BY message_id, emoji`,
    )
    .bind(viewer.id, viewer.tenantId, ...messageIds)
    .all<{
      messageId: string;
      emoji: string;
      count: number;
      mine: number;
    }>();

  return result.results;
}

async function hydrateMessages(
  viewer: User,
  rows: Message[],
): Promise<PublicMessage[]> {
  if (rows.length === 0) return [];

  const db = getDb();
  const messageIds = rows.map((row) => row.id);
  const senderIds = [...new Set(rows.map((row) => row.senderId))];
  const mediaIds = [
    ...new Set(
      rows
        .map((row) => row.mediaId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const [senderRows, receiptStates, reactionRows, mediaById] = await Promise.all([
    db
      .select()
      .from(users)
      .where(
        and(
          eq(users.tenantId, viewer.tenantId),
          inArray(users.id, senderIds),
        ),
      ),
    loadReceiptStates(viewer, messageIds),
    loadReactionAggregates(viewer, messageIds),
    loadPublicMedia(viewer, mediaIds),
  ]);
  const senderById = new Map(senderRows.map((row) => [row.id, row]));
  const receiptStateByMessage = new Map(
    receiptStates.map((state) => [state.messageId, state]),
  );
  const reactionsByMessage = new Map<
    string,
    Array<{ emoji: string; count: number; mine: boolean }>
  >();
  for (const reaction of reactionRows) {
    const list = reactionsByMessage.get(reaction.messageId) ?? [];
    list.push({
      emoji: reaction.emoji,
      count: Number(reaction.count),
      mine: Boolean(reaction.mine),
    });
    reactionsByMessage.set(reaction.messageId, list);
  }

  return rows.map((row) => {
    const sender = senderById.get(row.senderId);
    if (!sender) {
      throw new Error(`Message sender ${row.senderId} is unavailable.`);
    }
    const receiptState = receiptStateByMessage.get(row.id);
    const deliveryStatus = receiptState?.othersRead
      ? "read"
      : receiptState?.othersDelivered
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
      forwardedFromId: row.forwardedFromId,
      media: row.mediaId ? (mediaById.get(row.mediaId) ?? null) : null,
      status: row.status,
      editedAt: row.editedAt,
      createdAt: row.createdAt,
      sender: toPublicUser(sender),
      deliveryStatus,
      readByViewer: Boolean(receiptState?.viewerRead) || row.senderId === viewer.id,
      reactions: (reactionsByMessage.get(row.id) ?? []).sort((left, right) =>
        left.emoji.localeCompare(right.emoji),
      ),
    };
  });
}

function toPublicUser(
  user: Pick<
    User,
    | "id"
    | "displayName"
    | "avatarUrl"
    | "jobTitle"
    | "presenceState"
    | "statusEmoji"
    | "statusText"
    | "statusExpiresAt"
    | "accentColor"
    | "profileBadge"
    | "role"
    | "accountType"
    | "status"
    | "lastSeenAt"
  >,
): PublicUser {
  return {
    id: user.id,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    jobTitle: user.jobTitle,
    presenceState: user.presenceState,
    statusEmoji: user.statusEmoji,
    statusText: user.statusText,
    statusExpiresAt: user.statusExpiresAt,
    accentColor: user.accentColor,
    profileBadge: user.profileBadge,
    role: user.role,
    accountType: user.accountType,
    status: user.status,
    lastSeenAt: user.lastSeenAt,
  };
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
  outboxEventId: string | null;
  cursor: string;
  deduplicated: boolean;
}> {
  const [publicMessage] = await hydrateMessages(viewer, [row]);
  if (!publicMessage) {
    throw new Error("Existing message could not be hydrated.");
  }
  const outboxEventId = `outbox_${row.id}`;
  const [outbox] = await getDb()
    .select({ id: crmOutbox.id })
    .from(crmOutbox)
    .where(
      and(
        eq(crmOutbox.id, outboxEventId),
        eq(crmOutbox.tenantId, viewer.tenantId),
      ),
    )
    .limit(1);
  return {
    message: publicMessage,
    outboxEventId: outbox?.id ?? null,
    cursor: encodeMessageCursor(row),
    deduplicated: true,
  };
}

function messagePreview(value: string): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length <= 160 ? compact : `${compact.slice(0, 157)}…`;
}

function parseMessageKind(
  value: unknown,
): Exclude<Message["kind"], "system"> | null {
  if (value === undefined || value === null || value === "") return null;
  const kind = requiredString(value, "kind", { max: 20 });
  if (!["text", "file", "voice", "video"].includes(kind)) {
    throw new ApiError(
      400,
      "INVALID_MESSAGE_KIND",
      "kind must be text, file, voice or video.",
    );
  }
  return kind as Exclude<Message["kind"], "system">;
}

function parseAliasedId(
  canonical: unknown,
  alias: unknown,
  field: string,
): string | null {
  const parse = (value: unknown) =>
    optionalString(value, field, {
      max: 100,
      pattern: /^[A-Za-z0-9:_-]{1,100}$/,
    });
  const canonicalValue = parse(canonical);
  const aliasValue = parse(alias);
  if (
    canonicalValue &&
    aliasValue &&
    canonicalValue !== aliasValue
  ) {
    throw new ApiError(
      400,
      "AMBIGUOUS_FIELD",
      `${field} aliases must contain the same value.`,
    );
  }
  return canonicalValue ?? aliasValue;
}

function mediaFallback(kind: Message["kind"]): string {
  if (kind === "voice") return "Голосовое сообщение";
  if (kind === "video") return "Видеосообщение";
  if (kind === "file") return "Вложение";
  return "";
}

function mediaMatchesKind(
  purpose: "voice" | "video-message" | "attachment",
  kind: Message["kind"],
): boolean {
  return (
    (kind === "voice" && purpose === "voice") ||
    (kind === "video" && purpose === "video-message") ||
    (kind === "file" && purpose === "attachment")
  );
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
