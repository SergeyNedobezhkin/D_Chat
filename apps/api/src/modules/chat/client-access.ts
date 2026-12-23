import type { Chat, Prisma } from "@prisma/client";
import type { AuthPrincipal } from "../../common/auth-principal";

const client = { type: "CLIENT", scope: "EXTERNAL" } as const;

export function isClient(chat: Pick<Chat, "type" | "scope"> | null) {
  return chat?.type === client.type && chat.scope === client.scope;
}

export function guestAccess(principal: AuthPrincipal) {
  return principal.roles.includes("CUSTOMER") ? { role: "GUEST" as const, chat: client } : {};
}

// Keep membership changes, deletion and invitation redemption in one order per chat.
export async function lockChat(tx: Prisma.TransactionClient, tenantId: string, chatId: string) {
  await tx.$queryRaw`SELECT id FROM "Chat"
    WHERE "tenantId" = ${tenantId}::uuid AND id = ${chatId}::uuid FOR UPDATE`;
}
