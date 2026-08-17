import { getD1Binding } from "@/db";
import type { User } from "@/db/schema";
import { validateResourceId } from "./access";
import { ApiError } from "./http";

export const MAX_PINNED_CONVERSATIONS = 8;

type PinnedConversationRow = {
  conversationId: string;
};

/**
 * Returns only pins that the viewer can still open. Membership and active
 * conversation checks prevent a stale preference row from becoming an access
 * oracle after a user is removed from a chat.
 */
export async function listPinnedConversationIds(
  viewer: User,
): Promise<string[]> {
  const rows = await getD1Binding()
    .prepare(
      `SELECT pin.conversation_id AS conversationId
       FROM user_conversation_pins AS pin
       INNER JOIN members AS membership
         ON membership.tenant_id = pin.tenant_id
        AND membership.user_id = pin.user_id
        AND membership.conversation_id = pin.conversation_id
       INNER JOIN conversations AS conversation
         ON conversation.tenant_id = pin.tenant_id
        AND conversation.id = pin.conversation_id
       WHERE pin.tenant_id = ?
         AND pin.user_id = ?
         AND conversation.status = 'active'
       ORDER BY pin.position ASC, pin.updated_at ASC
       LIMIT ?`,
    )
    .bind(viewer.tenantId, viewer.id, MAX_PINNED_CONVERSATIONS)
    .all<PinnedConversationRow>();

  return rows.results.map((row) => row.conversationId);
}

/**
 * Atomically replaces the viewer's ordered pin set. The caller submits the
 * complete order, which makes pin, unpin and reorder one deterministic API and
 * avoids client-only state drifting between devices.
 */
export async function replacePinnedConversationIds(
  viewer: User,
  rawConversationIds: unknown,
  requestId: string,
): Promise<string[]> {
  const conversationIds = parsePinnedConversationIds(rawConversationIds);
  await requireAccessibleConversations(viewer, conversationIds);

  const d1 = getD1Binding();
  const now = new Date().toISOString();
  const statements = [
    d1
      .prepare(
        `DELETE FROM user_conversation_pins
         WHERE tenant_id = ? AND user_id = ?`,
      )
      .bind(viewer.tenantId, viewer.id),
    ...conversationIds.map((conversationId, position) =>
      d1
        .prepare(
          `INSERT INTO user_conversation_pins
            (tenant_id, user_id, conversation_id, position, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          viewer.tenantId,
          viewer.id,
          conversationId,
          position,
          now,
          now,
        ),
    ),
    d1
      .prepare(
        `INSERT INTO audit_log
          (id, tenant_id, actor_id, action, entity_type, entity_id,
           metadata_json, occurred_at)
         VALUES (?, ?, ?, 'user.pinned_conversations.update',
           'user_preference', ?, ?, ?)`,
      )
      .bind(
        `audit_${crypto.randomUUID()}`,
        viewer.tenantId,
        viewer.id,
        viewer.id,
        JSON.stringify({
          requestId,
          count: conversationIds.length,
        }),
        now,
      ),
  ];

  await d1.batch(statements);
  return conversationIds;
}

function parsePinnedConversationIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new ApiError(
      400,
      "INVALID_PINNED_CONVERSATIONS",
      "conversationIds must be an array.",
    );
  }
  if (value.length > MAX_PINNED_CONVERSATIONS) {
    throw new ApiError(
      400,
      "PINNED_CONVERSATION_LIMIT",
      `A maximum of ${MAX_PINNED_CONVERSATIONS} conversations can be pinned.`,
    );
  }

  const result = value.map((conversationId) => {
    if (typeof conversationId !== "string") {
      throw new ApiError(
        400,
        "INVALID_PINNED_CONVERSATIONS",
        "Every pinned conversation ID must be a string.",
      );
    }
    return validateResourceId(conversationId, "conversationId");
  });

  if (new Set(result).size !== result.length) {
    throw new ApiError(
      400,
      "DUPLICATE_PINNED_CONVERSATION",
      "A conversation can only be pinned once.",
    );
  }
  return result;
}

async function requireAccessibleConversations(
  viewer: User,
  conversationIds: string[],
): Promise<void> {
  if (conversationIds.length === 0) return;
  const placeholders = conversationIds.map(() => "?").join(", ");
  const rows = await getD1Binding()
    .prepare(
      `SELECT conversation.id AS conversationId
       FROM members AS membership
       INNER JOIN conversations AS conversation
         ON conversation.tenant_id = membership.tenant_id
        AND conversation.id = membership.conversation_id
       WHERE membership.tenant_id = ?
         AND membership.user_id = ?
         AND conversation.status = 'active'
         AND conversation.id IN (${placeholders})`,
    )
    .bind(viewer.tenantId, viewer.id, ...conversationIds)
    .all<PinnedConversationRow>();

  if (new Set(rows.results.map((row) => row.conversationId)).size !== conversationIds.length) {
    // Keep non-member, deleted and cross-tenant IDs indistinguishable.
    throw new ApiError(
      404,
      "CONVERSATION_NOT_FOUND",
      "One or more conversations are unavailable.",
    );
  }
}
