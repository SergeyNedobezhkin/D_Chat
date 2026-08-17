import { getD1Binding } from "@/db";
import type { User } from "@/db/schema";
import {
  requireConversationAccess,
  validateResourceId,
} from "./access";
import { ApiError } from "./http";

const PIN_BODY_LIMIT = 240;
const VISIBLE_MESSAGE_KINDS = new Set([
  "text",
  "system",
  "file",
  "voice",
  "video",
] as const);

type VisibleMessageKind =
  | "text"
  | "system"
  | "file"
  | "voice"
  | "video";

type PinRow = {
  pinnedMessageId: string;
  pinnedAt: string;
  messageId: string | null;
  body: string | null;
  kind: string | null;
  createdAt: string | null;
  senderDisplayName: string | null;
};

export type PublicConversationPin = {
  id: string;
  body: string;
  sender: {
    displayName: string;
  };
  kind: VisibleMessageKind;
  createdAt: string;
  pinnedAt: string;
};

export async function getConversationPin(
  viewer: User,
  rawConversationId: string,
): Promise<PublicConversationPin | null> {
  const conversationId = validateResourceId(
    rawConversationId,
    "conversationId",
  );
  await requireConversationAccess(viewer, conversationId, "read");
  return loadCurrentPin(viewer, conversationId);
}

export async function pinConversationMessage(
  viewer: User,
  rawConversationId: string,
  rawMessageId: string,
  requestId: string,
): Promise<PublicConversationPin | null> {
  const conversationId = validateResourceId(
    rawConversationId,
    "conversationId",
  );
  const messageId = validateResourceId(rawMessageId, "messageId");
  await requirePinMutationAccess(viewer, conversationId);

  const db = getD1Binding();
  const now = new Date().toISOString();
  const metadata = JSON.stringify({ requestId, messageId });
  const [pinWrite] = await db.batch([
    db
      .prepare(
        `INSERT INTO conversation_pins
          (tenant_id, conversation_id, message_id, pinned_by, pinned_at)
         SELECT m.tenant_id, m.conversation_id, m.id, ?, ?
         FROM messages AS m
         WHERE m.tenant_id = ?
           AND m.conversation_id = ?
           AND m.id = ?
           AND m.status IN ('visible', 'edited')
         ON CONFLICT(conversation_id) DO UPDATE SET
           tenant_id = excluded.tenant_id,
           message_id = excluded.message_id,
           pinned_by = excluded.pinned_by,
           pinned_at = excluded.pinned_at
         WHERE conversation_pins.tenant_id = excluded.tenant_id`,
      )
      .bind(viewer.id, now, viewer.tenantId, conversationId, messageId),
    db
      .prepare(
        `INSERT INTO audit_log
          (id, tenant_id, actor_id, action, entity_type, entity_id,
           conversation_id, metadata_json, occurred_at)
         SELECT ?, ?, ?, 'conversation.pin', 'conversation_pin', ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1
           FROM conversation_pins AS cp
           INNER JOIN messages AS m
             ON m.tenant_id = cp.tenant_id
            AND m.conversation_id = cp.conversation_id
            AND m.id = cp.message_id
            AND m.status IN ('visible', 'edited')
           WHERE cp.tenant_id = ?
             AND cp.conversation_id = ?
             AND cp.message_id = ?
         )`,
      )
      .bind(
        `audit_${crypto.randomUUID()}`,
        viewer.tenantId,
        viewer.id,
        conversationId,
        conversationId,
        metadata,
        now,
        viewer.tenantId,
        conversationId,
        messageId,
      ),
  ]);

  if (Number(pinWrite.meta?.changes ?? 0) !== 1) {
    // Keep missing, deleted, redacted and cross-conversation message IDs
    // indistinguishable to callers that only know this conversation.
    throw new ApiError(
      404,
      "PIN_MESSAGE_NOT_FOUND",
      "The requested message is unavailable for pinning.",
    );
  }

  return loadCurrentPin(viewer, conversationId);
}

export async function unpinConversationMessage(
  viewer: User,
  rawConversationId: string,
  requestId: string,
): Promise<void> {
  const conversationId = validateResourceId(
    rawConversationId,
    "conversationId",
  );
  await requirePinMutationAccess(viewer, conversationId);

  const db = getD1Binding();
  const current = await db
    .prepare(
      `SELECT message_id AS messageId
       FROM conversation_pins
       WHERE tenant_id = ? AND conversation_id = ?
       LIMIT 1`,
    )
    .bind(viewer.tenantId, conversationId)
    .first<{ messageId: string }>();
  if (!current) return;

  const now = new Date().toISOString();
  const metadata = JSON.stringify({ requestId, messageId: current.messageId });
  await db.batch([
    db
      .prepare(
        `INSERT INTO audit_log
          (id, tenant_id, actor_id, action, entity_type, entity_id,
           conversation_id, metadata_json, occurred_at)
         SELECT ?, ?, ?, 'conversation.unpin', 'conversation_pin', ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1
           FROM conversation_pins AS cp
           WHERE cp.tenant_id = ?
             AND cp.conversation_id = ?
             AND cp.message_id = ?
         )`,
      )
      .bind(
        `audit_${crypto.randomUUID()}`,
        viewer.tenantId,
        viewer.id,
        conversationId,
        conversationId,
        metadata,
        now,
        viewer.tenantId,
        conversationId,
        current.messageId,
      ),
    db
      .prepare(
        `DELETE FROM conversation_pins
         WHERE tenant_id = ?
           AND conversation_id = ?
           AND message_id = ?`,
      )
      .bind(viewer.tenantId, conversationId, current.messageId),
  ]);
}

async function requirePinMutationAccess(
  viewer: User,
  conversationId: string,
): Promise<void> {
  const access = await requireConversationAccess(viewer, conversationId, "read");
  if (access.conversation.status !== "active") {
    throw new ApiError(
      409,
      "CONVERSATION_READ_ONLY",
      "This conversation is currently read-only.",
    );
  }
  if (viewer.role === "auditor") {
    throw new ApiError(
      403,
      "READ_ONLY_ROLE",
      "Auditor accounts cannot manage pinned topics.",
    );
  }

  const tenantAdministrator =
    viewer.role === "owner" || viewer.role === "admin";
  const conversationAdministrator =
    access.membership.role === "owner" ||
    access.membership.role === "admin";
  const regularMemberCanPin =
    (access.conversation.kind === "direct" ||
      access.conversation.kind === "group") &&
    access.membership.role === "member" &&
    access.membership.canPost;
  if (
    !tenantAdministrator &&
    !conversationAdministrator &&
    !regularMemberCanPin
  ) {
    throw new ApiError(
      403,
      "PIN_FORBIDDEN",
      "You cannot manage the pinned topic in this conversation.",
    );
  }
}

async function loadCurrentPin(
  viewer: User,
  conversationId: string,
): Promise<PublicConversationPin | null> {
  const db = getD1Binding();
  const row = await db
    .prepare(
      `SELECT
         cp.message_id AS pinnedMessageId,
         cp.pinned_at AS pinnedAt,
         m.id AS messageId,
         m.body AS body,
         m.kind AS kind,
         m.created_at AS createdAt,
         u.display_name AS senderDisplayName
       FROM conversation_pins AS cp
       LEFT JOIN messages AS m
         ON m.tenant_id = cp.tenant_id
        AND m.conversation_id = cp.conversation_id
        AND m.id = cp.message_id
        AND m.status IN ('visible', 'edited')
       LEFT JOIN users AS u
         ON u.tenant_id = m.tenant_id
        AND u.id = m.sender_id
       WHERE cp.tenant_id = ? AND cp.conversation_id = ?
       LIMIT 1`,
    )
    .bind(viewer.tenantId, conversationId)
    .first<PinRow>();
  if (!row) return null;

  if (
    !row.messageId ||
    typeof row.body !== "string" ||
    !isVisibleMessageKind(row.kind) ||
    !row.createdAt ||
    !row.senderDisplayName
  ) {
    // A deleted/redacted message or broken sender relation must never retain
    // stale content in the pin API. The message predicate prevents deleting a
    // newer pin written concurrently after this read.
    await db
      .prepare(
        `DELETE FROM conversation_pins
         WHERE tenant_id = ?
           AND conversation_id = ?
           AND message_id = ?`,
      )
      .bind(viewer.tenantId, conversationId, row.pinnedMessageId)
      .run();
    return null;
  }

  return {
    id: row.messageId,
    body: truncatePinBody(row.body),
    sender: { displayName: row.senderDisplayName },
    kind: row.kind,
    createdAt: row.createdAt,
    pinnedAt: row.pinnedAt,
  };
}

function isVisibleMessageKind(value: string | null): value is VisibleMessageKind {
  return (
    typeof value === "string" &&
    VISIBLE_MESSAGE_KINDS.has(value as VisibleMessageKind)
  );
}

function truncatePinBody(body: string): string {
  const characters = Array.from(body);
  if (characters.length <= PIN_BODY_LIMIT) return body;
  return `${characters.slice(0, PIN_BODY_LIMIT - 1).join("")}…`;
}
