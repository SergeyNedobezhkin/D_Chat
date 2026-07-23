import { and, eq, lt } from "drizzle-orm";
import { getDb } from "@/db";
import {
  operationRequests,
  type OperationRequest,
  type User,
} from "@/db/schema";
import { ApiError } from "./http";

const RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

export async function requestFingerprint(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function findOperationRequest(
  viewer: User,
  scope: string,
  clientNonce: string,
  requestHash: string,
): Promise<OperationRequest | null> {
  const db = getDb();
  const now = new Date().toISOString();

  // Keep the idempotency table bounded without relying on a background job.
  await db
    .delete(operationRequests)
    .where(
      and(
        eq(operationRequests.tenantId, viewer.tenantId),
        eq(operationRequests.actorId, viewer.id),
        lt(operationRequests.expiresAt, now),
      ),
    );

  const [existing] = await db
    .select()
    .from(operationRequests)
    .where(
      and(
        eq(operationRequests.tenantId, viewer.tenantId),
        eq(operationRequests.actorId, viewer.id),
        eq(operationRequests.scope, scope),
        eq(operationRequests.clientNonce, clientNonce),
      ),
    )
    .limit(1);

  if (existing && existing.requestHash !== requestHash) {
    throw new ApiError(
      409,
      "IDEMPOTENCY_KEY_REUSED",
      "clientNonce was already used with a different request.",
    );
  }

  return existing ?? null;
}

export function operationRequestRow(input: {
  viewer: User;
  scope: string;
  clientNonce: string;
  requestHash: string;
  entityId: string;
  outboxEventId?: string | null;
  now: string;
}): typeof operationRequests.$inferInsert {
  return {
    tenantId: input.viewer.tenantId,
    actorId: input.viewer.id,
    scope: input.scope,
    clientNonce: input.clientNonce,
    requestHash: input.requestHash,
    entityId: input.entityId,
    outboxEventId: input.outboxEventId ?? null,
    createdAt: input.now,
    expiresAt: new Date(
      Date.parse(input.now) + RETENTION_MS,
    ).toISOString(),
  };
}

export function isUniqueConstraintError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.toLowerCase().includes("unique constraint");
}
