import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  auditLog,
  messageReports,
  messages,
  type MessageReport,
  type User,
} from "@/db/schema";
import { requireConversationAccess, validateResourceId } from "./access";
import { ApiError, optionalString, requiredString } from "./http";
import { isUniqueConstraintError } from "./idempotency";

const REPORT_REASONS = [
  "spam",
  "harassment",
  "sensitive",
  "data_leak",
  "other",
] as const;

export type PublicMessageReport = Omit<MessageReport, "tenantId">;

export async function reportMessage(
  viewer: User,
  messageId: string,
  input: Record<string, unknown>,
  requestId: string,
): Promise<{ report: PublicMessageReport; deduplicated: boolean }> {
  validateResourceId(messageId, "messageId");
  const reasonText = requiredString(input.reason, "reason", { max: 30 });
  if (!REPORT_REASONS.includes(reasonText as (typeof REPORT_REASONS)[number])) {
    throw new ApiError(
      400,
      "INVALID_REPORT_REASON",
      "reason must be spam, harassment, sensitive, data_leak or other.",
    );
  }
  const reason = reasonText as (typeof REPORT_REASONS)[number];
  const details = optionalString(input.details, "details", { max: 1_000 });
  const clientNonce = optionalString(input.clientNonce, "clientNonce", {
    max: 100,
    pattern: /^[A-Za-z0-9._:-]{8,100}$/,
  });

  const db = getDb();
  const [message] = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.id, messageId),
        eq(messages.tenantId, viewer.tenantId),
      ),
    )
    .limit(1);
  if (!message) {
    throw new ApiError(404, "MESSAGE_NOT_FOUND", "Message not found.");
  }
  await requireConversationAccess(viewer, message.conversationId, "read");
  if (message.senderId === viewer.id) {
    throw new ApiError(
      400,
      "SELF_REPORT_FORBIDDEN",
      "You cannot report your own message.",
    );
  }

  const [existing] = await db
    .select()
    .from(messageReports)
    .where(
      and(
        eq(messageReports.tenantId, viewer.tenantId),
        eq(messageReports.messageId, messageId),
        eq(messageReports.reporterId, viewer.id),
      ),
    )
    .limit(1);
  if (existing) {
    if (existing.reason !== reason || existing.details !== details) {
      throw new ApiError(
        409,
        "REPORT_ALREADY_EXISTS",
        "You have already reported this message.",
      );
    }
    return { report: stripTenant(existing), deduplicated: true };
  }

  const now = new Date().toISOString();
  const row = {
    id: `report_${crypto.randomUUID()}`,
    tenantId: viewer.tenantId,
    conversationId: message.conversationId,
    messageId,
    reporterId: viewer.id,
    reason,
    details,
    status: "open" as const,
    clientNonce,
    createdAt: now,
    updatedAt: now,
  } satisfies typeof messageReports.$inferInsert;
  try {
    await db.batch([
      db.insert(messageReports).values(row),
      db.insert(auditLog).values({
        id: `audit_${crypto.randomUUID()}`,
        tenantId: viewer.tenantId,
        actorId: viewer.id,
        action: "message.report",
        entityType: "message_report",
        entityId: row.id,
        conversationId: message.conversationId,
        metadataJson: JSON.stringify({
          requestId,
          messageId,
          reason,
        }),
        occurredAt: now,
      }),
    ]);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const [raced] = await db
        .select()
        .from(messageReports)
        .where(
          and(
            eq(messageReports.tenantId, viewer.tenantId),
            eq(messageReports.messageId, messageId),
            eq(messageReports.reporterId, viewer.id),
          ),
        )
        .limit(1);
      if (raced) {
        return { report: stripTenant(raced), deduplicated: true };
      }
    }
    throw error;
  }
  return {
    report: stripTenant(row as MessageReport),
    deduplicated: false,
  };
}

function stripTenant(report: MessageReport): PublicMessageReport {
  const { tenantId: _tenantId, ...publicReport } = report;
  void _tenantId;
  return publicReport;
}
