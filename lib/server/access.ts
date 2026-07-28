import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  conversations,
  members,
  type Conversation,
  type Member,
  type User,
} from "@/db/schema";
import { ApiError } from "./http";

export type ConversationAccess = {
  conversation: Conversation;
  membership: Member;
};

export function validateResourceId(value: string, label: string): string {
  if (!/^[A-Za-z0-9:_-]{1,100}$/.test(value)) {
    throw new ApiError(400, "INVALID_ID", `${label} has an invalid format.`);
  }
  return value;
}

export async function requireConversationAccess(
  viewer: User,
  conversationId: string,
  capability: "read" | "post" = "read",
): Promise<ConversationAccess> {
  validateResourceId(conversationId, "conversationId");

  const [access] = await getDb()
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
        eq(members.conversationId, conversationId),
        eq(members.userId, viewer.id),
        eq(members.tenantId, viewer.tenantId),
      ),
    )
    .limit(1);

  if (!access || access.conversation.tenantId !== viewer.tenantId) {
    // Do not reveal whether a cross-tenant or non-member conversation exists.
    throw new ApiError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
  }

  if (
    viewer.accountType === "customer" &&
    access.conversation.kind !== "customer"
  ) {
    // A stale membership must never bridge the external contour into an
    // internal conversation, even for read-only requests.
    throw new ApiError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
  }

  if (capability === "post") {
    if (viewer.role === "auditor") {
      throw new ApiError(
        403,
        "READ_ONLY_ROLE",
        "Auditor accounts cannot send messages.",
      );
    }
    if (!access.membership.canPost) {
      throw new ApiError(
        403,
        "POSTING_DISABLED",
        "Posting is disabled for this conversation member.",
      );
    }
    if (access.conversation.status !== "active") {
      throw new ApiError(
        409,
        "CONVERSATION_READ_ONLY",
        "This conversation is currently read-only.",
      );
    }
  }

  return access;
}
