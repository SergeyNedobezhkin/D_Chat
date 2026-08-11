import { and, eq, inArray } from "drizzle-orm";
import { getD1Binding, getDb } from "@/db";
import {
  auditLog,
  conversations,
  crmOutbox,
  members,
  operationRequests,
  users,
  type User,
} from "@/db/schema";
import { requireConversationAccess, validateResourceId } from "./access";
import { requireTenantRole } from "./auth";
import type { PublicConversation, PublicUser } from "./chat";
import { isFeatureEnabled } from "./feature-access";
import { ApiError, requiredString } from "./http";
import {
  findOperationRequest,
  isUniqueConstraintError,
  operationRequestRow,
  requestFingerprint,
} from "./idempotency";

const CREATE_SCOPE = "conversation.create";
const KINDS = ["direct", "group", "channel", "customer"] as const;
const ROOM_TYPES = ["chat", "meeting"] as const;
const SECURITY_LEVELS = [
  "standard",
  "confidential",
  "restricted",
] as const;

type ConversationKind = (typeof KINDS)[number];

export async function createConversation(
  viewer: User,
  input: Record<string, unknown>,
  requestId: string,
): Promise<{
  conversation: PublicConversation;
  outboxEventId: string | null;
  deduplicated: boolean;
}> {
  requireTenantRole(viewer, ["owner", "admin", "manager", "member", "guest"]);

  const title = requiredString(input.title, "title", { min: 2, max: 100 });
  if (/[\u0000-\u001f\u007f]/u.test(title)) {
    throw new ApiError(
      400,
      "INVALID_TITLE",
      "Conversation title contains unsupported control characters.",
    );
  }
  const kind = parseEnum(input.kind, "kind", KINDS);
  const roomType =
    input.roomType === undefined
      ? kind === "customer"
        ? "meeting"
        : "chat"
      : parseEnum(input.roomType, "roomType", ROOM_TYPES);
  if (
    (kind === "customer" && roomType !== "meeting") ||
    (kind !== "customer" && roomType !== "chat")
  ) {
    throw new ApiError(
      400,
      "INVALID_ROOM_TYPE",
      "Client meetings must use the customer conversation kind; regular chats cannot be marked as meetings.",
    );
  }
  const securityLevel =
    input.securityLevel === undefined
      ? "standard"
      : parseEnum(
          input.securityLevel,
          "securityLevel",
          SECURITY_LEVELS,
        );
  const clientNonce = requiredString(input.clientNonce, "clientNonce", {
    min: 8,
    max: 100,
  });
  if (!/^[A-Za-z0-9._:-]{8,100}$/.test(clientNonce)) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      "clientNonce has an invalid format.",
    );
  }

  if (
    kind === "channel" &&
    !hasRole(viewer, ["owner", "admin", "manager"])
  ) {
    throw new ApiError(
      403,
      "ROLE_FORBIDDEN",
      "Only owners, administrators and managers can create channels.",
    );
  }
  if (
    securityLevel === "restricted" &&
    !hasRole(viewer, ["owner", "admin"])
  ) {
    throw new ApiError(
      403,
      "ROLE_FORBIDDEN",
      "Only owners and administrators can create restricted conversations.",
    );
  }

  const participantIds = parseMemberIds(input).filter(
    (id) => id !== viewer.id,
  );
  const crm = parseCrmLink(input.crm);
  if (
    crm &&
    !hasRole(viewer, ["owner", "admin", "manager"])
  ) {
    throw new ApiError(
      403,
      "ROLE_FORBIDDEN",
      "Your role cannot link a conversation to CRM.",
    );
  }

  const requestHash = await requestFingerprint({
    title,
    kind,
    roomType,
    securityLevel,
    participantIds: [...participantIds].sort(),
    crm,
  });
  const existing = await findOperationRequest(
    viewer,
    CREATE_SCOPE,
    clientNonce,
    requestHash,
  );
  if (existing) {
    return {
      conversation: await loadConversation(viewer, existing.entityId),
      outboxEventId: existing.outboxEventId,
      deduplicated: true,
    };
  }
  const participants = await resolveParticipants(
    viewer,
    kind,
    participantIds,
  );
  if (kind === "direct") {
    const existingDirectId = await findExistingDirectConversation(
      viewer,
      participants[0]!.id,
    );
    if (existingDirectId) {
      return {
        conversation: await loadConversation(viewer, existingDirectId),
        outboxEventId: null,
        deduplicated: true,
      };
    }
  }

  const crmSyncEnabled = await isFeatureEnabled(viewer.tenantId, "crm_sync");
  const now = new Date().toISOString();
  const conversationId = `conv_${crypto.randomUUID()}`;
  const outboxEventId = crmSyncEnabled ? `outbox_${conversationId}` : null;
  const db = getDb();
  const conversationRow = {
    id: conversationId,
    tenantId: viewer.tenantId,
    kind,
    roomType,
    title,
    status: "active" as const,
    securityLevel,
    createdBy: viewer.id,
    crmEntityType: crm?.entityType ?? null,
    crmEntityId: crm?.entityId ?? null,
    createdAt: now,
    updatedAt: now,
  } satisfies typeof conversations.$inferInsert;
  const membershipRows = [
    {
      tenantId: viewer.tenantId,
      conversationId,
      userId: viewer.id,
      role: "owner" as const,
      canPost: true,
      joinedAt: now,
    },
    ...participants.map((participant) => ({
      tenantId: viewer.tenantId,
      conversationId,
      userId: participant.id,
      role: "member" as const,
      canPost: kind !== "channel",
      joinedAt: now,
    })),
  ] satisfies (typeof members.$inferInsert)[];
  const contentIncluded = securityLevel === "standard";

  try {
    await db.batch([
      db.insert(conversations).values(conversationRow),
      db.insert(members).values(membershipRows),
      db.insert(auditLog).values({
        id: `audit_${crypto.randomUUID()}`,
        tenantId: viewer.tenantId,
        actorId: viewer.id,
        action: "conversation.create",
        entityType: "conversation",
        entityId: conversationId,
        conversationId,
        metadataJson: JSON.stringify({
          requestId,
          kind,
          roomType,
          securityLevel,
          memberCount: membershipRows.length,
          crmLinked: Boolean(crm),
        }),
        occurredAt: now,
      }),
      ...(outboxEventId
        ? [
            db.insert(crmOutbox).values({
              id: outboxEventId,
              tenantId: viewer.tenantId,
              aggregateType: "conversation",
              aggregateId: conversationId,
              eventType: "chat.conversation.created.v1",
              payloadJson: JSON.stringify({
                version: 1,
                eventId: outboxEventId,
                tenantId: viewer.tenantId,
                occurredAt: now,
                conversation: {
                  id: conversationId,
                  kind,
                  roomType,
                  ...(contentIncluded ? { title } : {}),
                },
                crm,
                security: {
                  level: securityLevel,
                  contentIncluded,
                },
              }),
              status: "pending",
              attempts: 0,
              availableAt: now,
              createdAt: now,
            }),
          ]
        : []),
      db.insert(operationRequests).values(
        operationRequestRow({
          viewer,
          scope: CREATE_SCOPE,
          clientNonce,
          requestHash,
          entityId: conversationId,
          outboxEventId,
          now,
        }),
      ),
    ]);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const raced = await findOperationRequest(
        viewer,
        CREATE_SCOPE,
        clientNonce,
        requestHash,
      );
      if (raced) {
        return {
          conversation: await loadConversation(viewer, raced.entityId),
          outboxEventId: raced.outboxEventId,
          deduplicated: true,
        };
      }
    }
    throw error;
  }

  return {
    conversation: await loadConversation(viewer, conversationId),
    outboxEventId,
    deduplicated: false,
  };
}

export async function addConversationMember(
  viewer: User,
  conversationId: string,
  input: Record<string, unknown>,
  requestId: string,
): Promise<{
  conversation: PublicConversation;
  member: PublicUser & {
    conversationRole: "member" | "guest";
    canPost: boolean;
  };
  deduplicated: boolean;
}> {
  const access = await requireConversationAccess(viewer, conversationId, "read");
  const canManageMembers =
    hasRole(viewer, ["owner", "admin", "manager"]) ||
    access.membership.role === "owner" ||
    access.membership.role === "admin";
  if (!canManageMembers) {
    throw new ApiError(
      403,
      "MEMBERSHIP_FORBIDDEN",
      "You cannot add participants to this conversation.",
    );
  }
  if (access.conversation.kind === "direct") {
    throw new ApiError(
      409,
      "DIRECT_MEMBERSHIP_FIXED",
      "Direct conversations cannot accept additional participants.",
    );
  }
  if (access.conversation.status !== "active") {
    throw new ApiError(
      409,
      "CONVERSATION_READ_ONLY",
      "This conversation is currently read-only.",
    );
  }

  const userId = validateResourceId(
    requiredString(input.userId, "userId", { min: 1, max: 100 }),
    "userId",
  );
  if (userId === viewer.id) {
    throw new ApiError(
      409,
      "MEMBER_ALREADY_EXISTS",
      "The current user already belongs to this conversation.",
    );
  }

  const db = getDb();
  const [target] = await db
    .select()
    .from(users)
    .where(
      and(
        eq(users.id, userId),
        eq(users.tenantId, viewer.tenantId),
        eq(users.status, "active"),
      ),
    )
    .limit(1);
  if (!target) {
    throw new ApiError(
      404,
      "USER_NOT_FOUND",
      "The requested active user is unavailable in this workspace.",
    );
  }
  const conversationRole = "member" as const;
  const canPost = access.conversation.kind !== "channel";
  const existing = await db
    .select({ userId: members.userId })
    .from(members)
    .where(
      and(
        eq(members.tenantId, viewer.tenantId),
        eq(members.conversationId, conversationId),
        eq(members.userId, target.id),
      ),
    )
    .limit(1);
  if (existing.length > 0) {
    return {
      conversation: await loadConversation(viewer, conversationId),
      member: {
        ...toPublicUser(target),
        conversationRole,
        canPost,
      },
      deduplicated: true,
    };
  }

  const now = new Date().toISOString();
  try {
    await db.batch([
      db.insert(members).values({
        tenantId: viewer.tenantId,
        conversationId,
        userId: target.id,
        role: conversationRole,
        canPost,
        joinedAt: now,
      }),
      db
        .update(conversations)
        .set({ updatedAt: now })
        .where(
          and(
            eq(conversations.id, conversationId),
            eq(conversations.tenantId, viewer.tenantId),
          ),
        ),
      db.insert(auditLog).values({
        id: `audit_${crypto.randomUUID()}`,
        tenantId: viewer.tenantId,
        actorId: viewer.id,
        action: "conversation.member.add",
        entityType: "conversation_member",
        entityId: `${conversationId}:${target.id}`,
        conversationId,
        metadataJson: JSON.stringify({
          requestId,
          userId: target.id,
          conversationRole,
        }),
        occurredAt: now,
      }),
    ]);
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
  }

  return {
    conversation: await loadConversation(viewer, conversationId),
    member: {
      ...toPublicUser(target),
      conversationRole,
      canPost,
    },
    deduplicated: false,
  };
}

export async function removeConversationMember(
  viewer: User,
  conversationId: string,
  rawUserId: string,
  requestId: string,
): Promise<PublicConversation> {
  const userId = validateResourceId(rawUserId, "userId");
  const access = await requireConversationAccess(viewer, conversationId, "read");
  const canManageMembers =
    hasRole(viewer, ["owner", "admin"]) ||
    access.membership.role === "owner" ||
    access.membership.role === "admin";
  if (!canManageMembers) {
    throw new ApiError(403, "MEMBERSHIP_FORBIDDEN", "You cannot remove participants from this conversation.");
  }
  if (access.conversation.kind === "direct") {
    throw new ApiError(409, "DIRECT_MEMBERSHIP_FIXED", "Direct conversation membership cannot be changed.");
  }
  if (userId === viewer.id) {
    throw new ApiError(409, "OWNER_CANNOT_LEAVE", "Transfer ownership before leaving this conversation.");
  }

  const db = getDb();
  const [targetMembership] = await db
    .select()
    .from(members)
    .where(
      and(
        eq(members.tenantId, viewer.tenantId),
        eq(members.conversationId, conversationId),
        eq(members.userId, userId),
      ),
    )
    .limit(1);
  if (!targetMembership) {
    throw new ApiError(404, "MEMBER_NOT_FOUND", "Conversation member not found.");
  }
  if (targetMembership.role === "owner") {
    throw new ApiError(409, "OWNER_REMOVE_FORBIDDEN", "The conversation owner cannot be removed.");
  }

  const now = new Date().toISOString();
  await db.batch([
    db
      .delete(members)
      .where(
        and(
          eq(members.tenantId, viewer.tenantId),
          eq(members.conversationId, conversationId),
          eq(members.userId, userId),
        ),
      ),
    db
      .update(conversations)
      .set({ updatedAt: now })
      .where(
        and(
          eq(conversations.tenantId, viewer.tenantId),
          eq(conversations.id, conversationId),
        ),
      ),
    db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "conversation.member.remove",
      entityType: "conversation_member",
      entityId: `${conversationId}:${userId}`,
      conversationId,
      metadataJson: JSON.stringify({ requestId, userId }),
      occurredAt: now,
    }),
  ]);
  return loadConversation(viewer, conversationId);
}

export async function deleteConversation(
  viewer: User,
  conversationId: string,
  requestId: string,
): Promise<{ conversationId: string }> {
  const access = await requireConversationAccess(viewer, conversationId, "read");
  const canDelete =
    hasRole(viewer, ["owner", "admin"]) || access.membership.role === "owner";
  if (!canDelete) {
    throw new ApiError(403, "CONVERSATION_DELETE_FORBIDDEN", "Only the conversation owner can delete it.");
  }

  const now = new Date().toISOString();
  const db = getDb();
  await db.batch([
    db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "conversation.delete",
      entityType: "conversation",
      entityId: conversationId,
      conversationId,
      metadataJson: JSON.stringify({
        requestId,
        kind: access.conversation.kind,
        title: access.conversation.title,
      }),
      occurredAt: now,
    }),
    db
      .delete(conversations)
      .where(
        and(
          eq(conversations.tenantId, viewer.tenantId),
          eq(conversations.id, conversationId),
        ),
      ),
  ]);
  return { conversationId };
}

async function resolveParticipants(
  viewer: User,
  kind: ConversationKind,
  requestedIds: string[],
): Promise<User[]> {
  const db = getDb();
  const participantRows =
    requestedIds.length > 0
      ? await db
      .select()
      .from(users)
      .where(
        and(
          eq(users.tenantId, viewer.tenantId),
          eq(users.status, "active"),
          inArray(users.id, requestedIds),
        ),
      )
      : [];
  if (requestedIds.length > 0) {
    if (participantRows.length !== requestedIds.length) {
      throw new ApiError(
        400,
        "INVALID_PARTICIPANTS",
        "One or more participants are unavailable in this tenant.",
      );
    }
  }

  if (kind === "direct" && participantRows.length !== 1) {
    throw new ApiError(
      400,
      "INVALID_PARTICIPANTS",
      "A direct conversation requires exactly one other participant.",
    );
  }
  return participantRows;
}

async function loadConversation(
  viewer: User,
  conversationId: string,
): Promise<PublicConversation> {
  const db = getDb();
  const [row] = await db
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
        eq(members.conversationId, conversationId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new ApiError(
      409,
      "IDEMPOTENCY_TARGET_UNAVAILABLE",
      "The conversation created by this request is unavailable.",
    );
  }

  const memberRows = await db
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
        eq(members.conversationId, conversationId),
      ),
    );

  return {
    id: row.conversation.id,
    kind: row.conversation.kind,
    roomType: row.conversation.roomType,
    title: row.conversation.title,
    avatarUrl: row.conversation.avatarUrl,
    status: row.conversation.status,
    securityLevel: row.conversation.securityLevel,
    lastMessageAt: row.conversation.lastMessageAt,
    lastMessagePreview: row.conversation.lastMessagePreview,
    unreadCount: 0,
    memberRole: row.membership.role,
    canPost: row.membership.canPost,
    crm:
      row.conversation.crmEntityType && row.conversation.crmEntityId
        ? {
            entityType: row.conversation.crmEntityType,
            entityId: row.conversation.crmEntityId,
          }
        : null,
    members: memberRows.map(({ membership, user }) => ({
      ...toPublicUser(user),
      conversationRole: membership.role,
      canPost: membership.canPost,
    })),
  };
}

function parseParticipantIds(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      "participantIds must be an array with at most 20 items.",
    );
  }
  const result = [...new Set(value.map((item) => {
    if (typeof item !== "string") {
      throw new ApiError(
        400,
        "INVALID_FIELD",
        "participantIds must contain strings.",
      );
    }
    return validateResourceId(item, "participantId");
  }))];
  return result;
}

function parseMemberIds(input: Record<string, unknown>): string[] {
  const canonical = parseParticipantIds(input.memberIds);
  const legacy = parseParticipantIds(input.participantIds);
  if (input.memberIds !== undefined && input.participantIds !== undefined) {
    const canonicalKey = [...canonical].sort().join("\u0000");
    const legacyKey = [...legacy].sort().join("\u0000");
    if (canonicalKey !== legacyKey) {
      throw new ApiError(
        400,
        "AMBIGUOUS_MEMBERS",
        "memberIds and participantIds must contain the same users when both are provided.",
      );
    }
  }
  return input.memberIds !== undefined ? canonical : legacy;
}

async function findExistingDirectConversation(
  viewer: User,
  otherUserId: string,
): Promise<string | null> {
  const result = await getD1Binding()
    .prepare(
      `SELECT c.id
       FROM conversations AS c
       INNER JOIN members AS mine
         ON mine.tenant_id = c.tenant_id
        AND mine.conversation_id = c.id
        AND mine.user_id = ?
       INNER JOIN members AS theirs
         ON theirs.tenant_id = c.tenant_id
        AND theirs.conversation_id = c.id
        AND theirs.user_id = ?
       WHERE c.tenant_id = ?
         AND c.kind = 'direct'
         AND c.status = 'active'
         AND (
           SELECT COUNT(*)
           FROM members AS all_members
           WHERE all_members.tenant_id = c.tenant_id
             AND all_members.conversation_id = c.id
         ) = 2
       ORDER BY c.created_at
       LIMIT 1`,
    )
    .bind(viewer.id, otherUserId, viewer.tenantId)
    .first<{ id: string }>();
  return result?.id ?? null;
}

function parseCrmLink(value: unknown): {
  entityType: string;
  entityId: string;
} | null {
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "INVALID_FIELD", "crm must be an object.");
  }
  const record = value as Record<string, unknown>;
  return {
    entityType: requiredString(record.entityType, "crm.entityType", {
      max: 40,
    }),
    entityId: requiredString(record.entityId, "crm.entityId", {
      max: 100,
    }),
  };
}

function parseEnum<const T extends readonly string[]>(
  value: unknown,
  field: string,
  allowed: T,
): T[number] {
  const normalized = requiredString(value, field, { max: 40 });
  if (!allowed.includes(normalized)) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      `${field} has an unsupported value.`,
    );
  }
  return normalized as T[number];
}

function toPublicUser(user: User): PublicUser {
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

function hasRole(viewer: User, allowed: readonly User["role"][]): boolean {
  return allowed.includes(viewer.role);
}
