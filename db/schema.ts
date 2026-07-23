import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

const isoNow = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const tenants = sqliteTable(
  "tenants",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    status: text("status", {
      enum: ["active", "suspended"],
    })
      .notNull()
      .default("active"),
    createdAt: text("created_at").notNull().default(isoNow),
    updatedAt: text("updated_at").notNull().default(isoNow),
  },
  (table) => [
    uniqueIndex("tenants_slug_uidx").on(table.slug),
    index("tenants_status_idx").on(table.status),
    check(
      "tenants_status_check",
      sql`${table.status} in ('active', 'suspended')`,
    ),
  ],
);

export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    avatarUrl: text("avatar_url"),
    role: text("role", {
      enum: ["owner", "admin", "manager", "member", "auditor", "guest"],
    })
      .notNull()
      .default("member"),
    accountType: text("account_type", {
      enum: ["internal", "customer"],
    })
      .notNull()
      .default("internal"),
    status: text("status", {
      enum: ["active", "invited", "disabled"],
    })
      .notNull()
      .default("active"),
    lastSeenAt: text("last_seen_at"),
    createdAt: text("created_at").notNull().default(isoNow),
    updatedAt: text("updated_at").notNull().default(isoNow),
  },
  (table) => [
    uniqueIndex("users_email_uidx").on(table.email),
    index("users_tenant_idx").on(table.tenantId),
    index("users_tenant_status_idx").on(table.tenantId, table.status),
    check(
      "users_role_check",
      sql`${table.role} in ('owner', 'admin', 'manager', 'member', 'auditor', 'guest')`,
    ),
    check(
      "users_account_type_check",
      sql`${table.accountType} in ('internal', 'customer')`,
    ),
    check(
      "users_status_check",
      sql`${table.status} in ('active', 'invited', 'disabled')`,
    ),
  ],
);

export const conversations = sqliteTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    kind: text("kind", {
      enum: ["direct", "group", "channel", "customer"],
    }).notNull(),
    title: text("title").notNull(),
    avatarUrl: text("avatar_url"),
    status: text("status", {
      enum: ["active", "archived", "locked"],
    })
      .notNull()
      .default("active"),
    securityLevel: text("security_level", {
      enum: ["standard", "confidential", "restricted"],
    })
      .notNull()
      .default("standard"),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    crmEntityType: text("crm_entity_type"),
    crmEntityId: text("crm_entity_id"),
    lastMessageAt: text("last_message_at"),
    lastMessagePreview: text("last_message_preview"),
    createdAt: text("created_at").notNull().default(isoNow),
    updatedAt: text("updated_at").notNull().default(isoNow),
  },
  (table) => [
    index("conversations_tenant_last_message_idx").on(
      table.tenantId,
      table.lastMessageAt,
    ),
    index("conversations_crm_idx").on(
      table.tenantId,
      table.crmEntityType,
      table.crmEntityId,
    ),
    check(
      "conversations_kind_check",
      sql`${table.kind} in ('direct', 'group', 'channel', 'customer')`,
    ),
    check(
      "conversations_status_check",
      sql`${table.status} in ('active', 'archived', 'locked')`,
    ),
    check(
      "conversations_security_level_check",
      sql`${table.securityLevel} in ('standard', 'confidential', 'restricted')`,
    ),
  ],
);

export const members = sqliteTable(
  "members",
  {
    tenantId: text("tenant_id").notNull(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", {
      enum: ["owner", "admin", "member", "guest"],
    })
      .notNull()
      .default("member"),
    canPost: integer("can_post", { mode: "boolean" }).notNull().default(true),
    joinedAt: text("joined_at").notNull().default(isoNow),
  },
  (table) => [
    primaryKey({
      name: "members_pk",
      columns: [table.conversationId, table.userId],
    }),
    index("members_tenant_user_idx").on(table.tenantId, table.userId),
    index("members_conversation_idx").on(table.conversationId),
    check(
      "members_role_check",
      sql`${table.role} in ('owner', 'admin', 'member', 'guest')`,
    ),
    check("members_can_post_check", sql`${table.canPost} in (0, 1)`),
  ],
);

export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    senderId: text("sender_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    kind: text("kind", {
      enum: ["text", "system", "file", "voice"],
    })
      .notNull()
      .default("text"),
    body: text("body").notNull(),
    replyToId: text("reply_to_id").references(
      (): AnySQLiteColumn => messages.id,
      { onDelete: "set null" },
    ),
    clientNonce: text("client_nonce"),
    status: text("status", {
      enum: ["visible", "edited", "deleted", "redacted"],
    })
      .notNull()
      .default("visible"),
    editedAt: text("edited_at"),
    createdAt: text("created_at").notNull().default(isoNow),
  },
  (table) => [
    index("messages_tenant_conversation_created_idx").on(
      table.tenantId,
      table.conversationId,
      table.createdAt,
    ),
    index("messages_reply_idx").on(table.replyToId),
    index("messages_tenant_conversation_sender_status_idx").on(
      table.tenantId,
      table.conversationId,
      table.senderId,
      table.status,
    ),
    uniqueIndex("messages_client_nonce_uidx").on(
      table.conversationId,
      table.senderId,
      table.clientNonce,
    ),
    check(
      "messages_kind_check",
      sql`${table.kind} in ('text', 'system', 'file', 'voice')`,
    ),
    check(
      "messages_status_check",
      sql`${table.status} in ('visible', 'edited', 'deleted', 'redacted')`,
    ),
  ],
);

export const receipts = sqliteTable(
  "receipts",
  {
    tenantId: text("tenant_id").notNull(),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deliveredAt: text("delivered_at"),
    readAt: text("read_at"),
  },
  (table) => [
    primaryKey({
      name: "receipts_pk",
      columns: [table.messageId, table.userId],
    }),
    index("receipts_tenant_user_read_idx").on(
      table.tenantId,
      table.userId,
      table.readAt,
    ),
  ],
);

export const messageReactions = sqliteTable(
  "message_reactions",
  {
    tenantId: text("tenant_id").notNull(),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    emoji: text("emoji").notNull(),
    createdAt: text("created_at").notNull().default(isoNow),
  },
  (table) => [
    primaryKey({
      name: "message_reactions_pk",
      columns: [table.messageId, table.userId, table.emoji],
    }),
    index("message_reactions_tenant_message_idx").on(
      table.tenantId,
      table.messageId,
    ),
    index("message_reactions_tenant_user_idx").on(
      table.tenantId,
      table.userId,
    ),
    check(
      "message_reactions_emoji_check",
      sql`length(${table.emoji}) between 1 and 16`,
    ),
  ],
);

export const operationRequests = sqliteTable(
  "operation_requests",
  {
    tenantId: text("tenant_id").notNull(),
    actorId: text("actor_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    clientNonce: text("client_nonce").notNull(),
    requestHash: text("request_hash").notNull(),
    entityId: text("entity_id").notNull(),
    outboxEventId: text("outbox_event_id"),
    createdAt: text("created_at").notNull().default(isoNow),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "operation_requests_pk",
      columns: [
        table.tenantId,
        table.actorId,
        table.scope,
        table.clientNonce,
      ],
    }),
    index("operation_requests_expiry_idx").on(
      table.tenantId,
      table.expiresAt,
    ),
    check(
      "operation_requests_scope_check",
      sql`length(${table.scope}) between 1 and 160`,
    ),
    check(
      "operation_requests_nonce_check",
      sql`length(${table.clientNonce}) between 8 and 100`,
    ),
  ],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    actorId: text("actor_id").references(() => users.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    conversationId: text("conversation_id").references(
      () => conversations.id,
      { onDelete: "set null" },
    ),
    metadataJson: text("metadata_json").notNull().default("{}"),
    occurredAt: text("occurred_at").notNull().default(isoNow),
  },
  (table) => [
    index("audit_log_tenant_occurred_idx").on(
      table.tenantId,
      table.occurredAt,
    ),
    index("audit_log_entity_idx").on(
      table.tenantId,
      table.entityType,
      table.entityId,
    ),
  ],
);

export const crmOutbox = sqliteTable(
  "crm_outbox",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    eventType: text("event_type").notNull(),
    payloadJson: text("payload_json").notNull(),
    status: text("status", {
      enum: ["pending", "processing", "processed", "failed"],
    })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: text("available_at").notNull().default(isoNow),
    lockedAt: text("locked_at"),
    processedAt: text("processed_at"),
    lastError: text("last_error"),
    createdAt: text("created_at").notNull().default(isoNow),
  },
  (table) => [
    index("crm_outbox_dispatch_idx").on(
      table.status,
      table.availableAt,
      table.createdAt,
    ),
    index("crm_outbox_tenant_aggregate_idx").on(
      table.tenantId,
      table.aggregateType,
      table.aggregateId,
    ),
    check(
      "crm_outbox_status_check",
      sql`${table.status} in ('pending', 'processing', 'processed', 'failed')`,
    ),
  ],
);

export type User = typeof users.$inferSelect;
export type Tenant = typeof tenants.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Member = typeof members.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Receipt = typeof receipts.$inferSelect;
export type MessageReaction = typeof messageReactions.$inferSelect;
export type OperationRequest = typeof operationRequests.$inferSelect;
