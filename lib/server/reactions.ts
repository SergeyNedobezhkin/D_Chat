import { and, eq, ne } from "drizzle-orm";
import { getDb } from "@/db";
import {
  auditLog,
  crmOutbox,
  messageReactions,
  messages,
  operationRequests,
  type User,
} from "@/db/schema";
import { requireConversationAccess, validateResourceId } from "./access";
import { ApiError, optionalString, requiredString } from "./http";
import {
  findOperationRequest,
  isUniqueConstraintError,
  operationRequestRow,
  requestFingerprint,
} from "./idempotency";

const ALLOWED_REACTIONS = new Set([
  "👍",
  "❤️",
  "🔥",
  "🎉",
  "👏",
  "💡",
  "✅",
  "👀",
  "👌",
]);

export type PublicReaction = {
  emoji: string;
  count: number;
  mine: boolean;
};

export async function toggleMessageReaction(
  viewer: User,
  conversationId: string,
  messageId: string,
  input: Record<string, unknown>,
  requestId: string,
): Promise<{
  reactions: PublicReaction[];
  changed: boolean;
  active: boolean;
  deduplicated: boolean;
  outboxEventId: string | null;
}> {
  await requireConversationAccess(viewer, conversationId, "post");
  validateResourceId(messageId, "messageId");
  const emoji = requiredString(input.emoji, "emoji", {
    min: 1,
    max: 16,
    trim: false,
  });
  if (!ALLOWED_REACTIONS.has(emoji)) {
    throw new ApiError(
      400,
      "REACTION_NOT_ALLOWED",
      "This reaction is not available in D_Chat.",
    );
  }
  const clientNonce = optionalString(input.clientNonce, "clientNonce", {
    max: 100,
    pattern: /^[A-Za-z0-9._:-]{8,100}$/,
  });
  const operationScope = `reaction.toggle:${messageId}`;
  const operationHash = await requestFingerprint({
    conversationId,
    messageId,
    emoji,
  });
  if (clientNonce) {
    const operation = await findOperationRequest(
      viewer,
      operationScope,
      clientNonce,
      operationHash,
    );
    if (operation) {
      const reactions = await listMessageReactions(viewer, messageId);
      return {
        reactions,
        changed: false,
        active: reactions.some(
          (reaction) => reaction.emoji === emoji && reaction.mine,
        ),
        deduplicated: true,
        outboxEventId: operation.outboxEventId,
      };
    }
  }

  const db = getDb();
  const [target] = await db
    .select({ id: messages.id })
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

  const [existing] = await db
    .select({ emoji: messageReactions.emoji })
    .from(messageReactions)
    .where(
      and(
        eq(messageReactions.tenantId, viewer.tenantId),
        eq(messageReactions.messageId, messageId),
        eq(messageReactions.userId, viewer.id),
        eq(messageReactions.emoji, emoji),
      ),
    )
    .limit(1);
  const now = new Date().toISOString();
  const outboxEventId = `outbox_reaction_${crypto.randomUUID()}`;
  const active = !existing;
  const action = active ? "message.reaction.add" : "message.reaction.remove";
  const eventType = active
    ? "chat.message.reaction.added.v1"
    : "chat.message.reaction.removed.v1";
  const reactionWrite = active
    ? db.insert(messageReactions).values({
        tenantId: viewer.tenantId,
        messageId,
        userId: viewer.id,
        emoji,
        createdAt: now,
      })
    : db
        .delete(messageReactions)
        .where(
          and(
            eq(messageReactions.tenantId, viewer.tenantId),
            eq(messageReactions.messageId, messageId),
            eq(messageReactions.userId, viewer.id),
            eq(messageReactions.emoji, emoji),
          ),
        );
  const auditWrite = db.insert(auditLog).values({
    id: `audit_${crypto.randomUUID()}`,
    tenantId: viewer.tenantId,
    actorId: viewer.id,
    action,
    entityType: "message",
    entityId: messageId,
    conversationId,
    metadataJson: JSON.stringify({ requestId, emoji }),
    occurredAt: now,
  });
  const outboxWrite = db.insert(crmOutbox).values({
    id: outboxEventId,
    tenantId: viewer.tenantId,
    aggregateType: "conversation",
    aggregateId: conversationId,
    eventType,
    payloadJson: JSON.stringify({
      version: 1,
      eventId: outboxEventId,
      tenantId: viewer.tenantId,
      occurredAt: now,
      conversationId,
      messageId,
      actorId: viewer.id,
      emoji,
      active,
    }),
    status: "pending",
    attempts: 0,
    availableAt: now,
    createdAt: now,
  });

  try {
    if (clientNonce) {
      await db.batch([
        reactionWrite,
        auditWrite,
        outboxWrite,
        db.insert(operationRequests).values(
          operationRequestRow({
            viewer,
            scope: operationScope,
            clientNonce,
            requestHash: operationHash,
            entityId: messageId,
            outboxEventId,
            now,
          }),
        ),
      ]);
    } else {
      await db.batch([reactionWrite, auditWrite, outboxWrite]);
    }
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    if (clientNonce) {
      const raced = await findOperationRequest(
        viewer,
        operationScope,
        clientNonce,
        operationHash,
      );
      if (raced) {
        const reactions = await listMessageReactions(viewer, messageId);
        return {
          reactions,
          changed: false,
          active: reactions.some(
            (reaction) => reaction.emoji === emoji && reaction.mine,
          ),
          deduplicated: true,
          outboxEventId: raced.outboxEventId,
        };
      }
    }
    const reactions = await listMessageReactions(viewer, messageId);
    return {
      reactions,
      changed: false,
      active: reactions.some(
        (reaction) => reaction.emoji === emoji && reaction.mine,
      ),
      deduplicated: true,
      outboxEventId: null,
    };
  }

  return {
    reactions: await listMessageReactions(viewer, messageId),
    changed: true,
    active,
    deduplicated: false,
    outboxEventId,
  };
}

async function listMessageReactions(
  viewer: User,
  messageId: string,
): Promise<PublicReaction[]> {
  const rows = await getDb()
    .select({
      emoji: messageReactions.emoji,
      userId: messageReactions.userId,
    })
    .from(messageReactions)
    .where(
      and(
        eq(messageReactions.tenantId, viewer.tenantId),
        eq(messageReactions.messageId, messageId),
      ),
    );

  const aggregates = new Map<string, PublicReaction>();
  for (const row of rows) {
    const aggregate = aggregates.get(row.emoji) ?? {
      emoji: row.emoji,
      count: 0,
      mine: false,
    };
    aggregate.count += 1;
    aggregate.mine ||= row.userId === viewer.id;
    aggregates.set(row.emoji, aggregate);
  }

  return [...aggregates.values()].sort((left, right) =>
    left.emoji.localeCompare(right.emoji),
  );
}
