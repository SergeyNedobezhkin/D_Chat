import type { MessageReactionView } from "@d-chat/contracts";
import { Prisma } from "@prisma/client";

export async function loadReactionAggregates(
  client: Prisma.TransactionClient,
  viewer: { tenantId: string; userId: string },
  messageIds: string[],
): Promise<Map<string, MessageReactionView[]>> {
  const result = new Map<string, MessageReactionView[]>();
  if (!messageIds.length) return result;

  const rows = await client.$queryRaw<
    Array<{
      messageId: string;
      emoji: string;
      count: bigint;
      mine: boolean;
    }>
  >(Prisma.sql`
    SELECT "messageId", emoji, COUNT(*)::bigint AS "count",
      BOOL_OR("userId" = ${viewer.userId}::uuid) AS "mine"
    FROM "MessageReaction"
    WHERE "tenantId" = ${viewer.tenantId}::uuid
      AND "messageId" IN (${Prisma.join(
        messageIds.map((messageId) => Prisma.sql`${messageId}::uuid`),
      )})
    GROUP BY "messageId", emoji
  `);
  for (const row of rows) {
    const reactions = result.get(row.messageId) ?? [];
    reactions.push({
      emoji: row.emoji,
      count: Number(row.count),
      mine: row.mine,
    });
    result.set(row.messageId, reactions);
  }
  for (const reactions of result.values()) {
    reactions.sort((left, right) => left.emoji.localeCompare(right.emoji));
  }
  return result;
}
