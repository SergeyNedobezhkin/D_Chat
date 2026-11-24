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
    avatarObjectKey: text("avatar_object_key"),
    jobTitle: text("job_title"),
    bio: text("bio"),
    presenceState: text("presence_state", {
      enum: ["available", "focus", "away", "dnd"],
    })
      .notNull()
      .default("available"),
    statusEmoji: text("status_emoji"),
    statusText: text("status_text"),
    statusExpiresAt: text("status_expires_at"),
    accentColor: text("accent_color", {
      enum: ["sapphire", "emerald", "amethyst", "coral", "champagne"],
    })
      .notNull()
      .default("sapphire"),
    profileBadge: text("profile_badge", {
      enum: ["none", "expert", "leader", "creator", "trusted"],
    })
      .notNull()
      .default("none"),
    chatDensity: text("chat_density", {
      enum: ["comfortable", "compact"],
    })
      .notNull()
      .default("comfortable"),
    chatWallpaper: text("chat_wallpaper", {
      enum: ["midnight", "graphite", "aurora", "plain"],
    })
      .notNull()
      .default("midnight"),
    motionEnabled: integer("motion_enabled", { mode: "boolean" })
      .notNull()
      .default(true),
    enterToSend: integer("enter_to_send", { mode: "boolean" })
      .notNull()
      .default(true),
    showMessagePreview: integer("show_message_preview", { mode: "boolean" })
      .notNull()
      .default(true),
    callNoiseSuppression: integer("call_noise_suppression", {
      mode: "boolean",
    })
      .notNull()
      .default(true),
    callAutoGain: integer("call_auto_gain", { mode: "boolean" })
      .notNull()
      .default(true),
    callHdVideo: integer("call_hd_video", { mode: "boolean" })
      .notNull()
      .default(true),
    callMirrorVideo: integer("call_mirror_video", { mode: "boolean" })
      .notNull()
      .default(true),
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
    check(
      "users_presence_state_check",
      sql`${table.presenceState} in ('available', 'focus', 'away', 'dnd')`,
    ),
    check(
      "users_accent_color_check",
      sql`${table.accentColor} in ('sapphire', 'emerald', 'amethyst', 'coral', 'champagne')`,
    ),
    check(
      "users_profile_badge_check",
      sql`${table.profileBadge} in ('none', 'expert', 'leader', 'creator', 'trusted')`,
    ),
    check(
      "users_chat_density_check",
      sql`${table.chatDensity} in ('comfortable', 'compact')`,
    ),
    check(
      "users_chat_wallpaper_check",
      sql`${table.chatWallpaper} in ('midnight', 'graphite', 'aurora', 'plain')`,
    ),
    check("users_motion_enabled_check", sql`${table.motionEnabled} in (0, 1)`),
    check("users_enter_to_send_check", sql`${table.enterToSend} in (0, 1)`),
    check(
      "users_show_message_preview_check",
      sql`${table.showMessagePreview} in (0, 1)`,
    ),
    check(
      "users_call_noise_suppression_check",
      sql`${table.callNoiseSuppression} in (0, 1)`,
    ),
    check(
      "users_call_auto_gain_check",
      sql`${table.callAutoGain} in (0, 1)`,
    ),
    check("users_call_hd_video_check", sql`${table.callHdVideo} in (0, 1)`),
    check(
      "users_call_mirror_video_check",
      sql`${table.callMirrorVideo} in (0, 1)`,
    ),
  ],
);

export const emailVerifications = sqliteTable("email_verifications", {
  challengeHash: text("challenge_hash").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull().references(() => authAccounts.id, { onDelete: "cascade" }),
  passwordHash: text("password_hash").notNull(),
  codeHash: text("code_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  attempts: integer("attempts").notNull().default(0),
  consumedAt: text("consumed_at"),
}, (table) => [
  uniqueIndex("email_verifications_user_uidx").on(table.userId),
  index("email_verifications_expiry_idx").on(table.expiresAt),
]);

export const contacts = sqliteTable(
  "contacts",
  {
    tenantId: text("tenant_id").notNull(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    contactUserId: text("contact_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull().default(isoNow),
  },
  (table) => [
    primaryKey({
      name: "contacts_pk",
      columns: [table.ownerUserId, table.contactUserId],
    }),
    index("contacts_tenant_owner_idx").on(table.tenantId, table.ownerUserId),
    index("contacts_tenant_contact_idx").on(table.tenantId, table.contactUserId),
    check("contacts_not_self_check", sql`${table.ownerUserId} <> ${table.contactUserId}`),
  ],
);

export const authAccounts = sqliteTable(
  "auth_accounts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider", {
      enum: ["local", "github", "google"],
    }).notNull(),
    providerSubject: text("provider_subject").notNull(),
    passwordHash: text("password_hash"),
    createdAt: text("created_at").notNull().default(isoNow),
    updatedAt: text("updated_at").notNull().default(isoNow),
    lastLoginAt: text("last_login_at"),
  },
  (table) => [
    uniqueIndex("auth_accounts_provider_subject_uidx").on(
      table.provider,
      table.providerSubject,
    ),
    uniqueIndex("auth_accounts_user_provider_uidx").on(
      table.userId,
      table.provider,
    ),
    index("auth_accounts_user_idx").on(table.userId),
    check(
      "auth_accounts_provider_check",
      sql`${table.provider} in ('local', 'github', 'google')`,
    ),
    check(
      "auth_accounts_password_check",
      sql`((${table.provider} = 'local' and ${table.passwordHash} is not null) or (${table.provider} != 'local' and ${table.passwordHash} is null))`,
    ),
  ],
);

export const authSessions = sqliteTable(
  "auth_sessions",
  {
    sessionHash: text("session_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    userAgentHash: text("user_agent_hash"),
    ipHash: text("ip_hash"),
    createdAt: text("created_at").notNull().default(isoNow),
    lastSeenAt: text("last_seen_at").notNull().default(isoNow),
    expiresAt: text("expires_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    index("auth_sessions_user_idx").on(table.userId),
    index("auth_sessions_expiry_idx").on(table.expiresAt),
  ],
);

export const oauthFlows = sqliteTable(
  "oauth_flows",
  {
    stateHash: text("state_hash").primaryKey(),
    provider: text("provider", {
      enum: ["github", "google"],
    }).notNull(),
    verifierCiphertext: text("verifier_ciphertext").notNull(),
    returnTo: text("return_to").notNull().default("/"),
    createdAt: text("created_at").notNull().default(isoNow),
    expiresAt: text("expires_at").notNull(),
    usedAt: text("used_at"),
  },
  (table) => [
    index("oauth_flows_expiry_idx").on(table.expiresAt),
    check(
      "oauth_flows_provider_check",
      sql`${table.provider} in ('github', 'google')`,
    ),
  ],
);

export const authRateLimits = sqliteTable(
  "auth_rate_limits",
  {
    bucketHash: text("bucket_hash").notNull(),
    windowStart: integer("window_start").notNull(),
    requestCount: integer("request_count").notNull().default(1),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "auth_rate_limits_pk",
      columns: [table.bucketHash, table.windowStart],
    }),
    index("auth_rate_limits_expiry_idx").on(table.expiresAt),
    check("auth_rate_limits_count_check", sql`${table.requestCount} > 0`),
  ],
);

export const authRequests = sqliteTable(
  "auth_requests",
  {
    scope: text("scope").notNull(),
    nonceHash: text("nonce_hash").notNull(),
    requestHash: text("request_hash").notNull(),
    resultUserId: text("result_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: text("created_at").notNull().default(isoNow),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "auth_requests_pk",
      columns: [table.scope, table.nonceHash],
    }),
    index("auth_requests_expiry_idx").on(table.expiresAt),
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
    roomType: text("room_type", {
      enum: ["chat", "meeting"],
    })
      .notNull()
      .default("chat"),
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
      "conversations_room_type_check",
      sql`${table.roomType} in ('chat', 'meeting')`,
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

/**
 * A personal, ordered set of conversations shown in the viewer's pinned-chat
 * rail. This is deliberately separate from `conversation_pins`, which stores
 * the one shared pinned message (topic) inside a conversation.
 */
export const userConversationPins = sqliteTable(
  "user_conversation_pins",
  {
    tenantId: text("tenant_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    createdAt: text("created_at").notNull().default(isoNow),
    updatedAt: text("updated_at").notNull().default(isoNow),
  },
  (table) => [
    primaryKey({
      name: "user_conversation_pins_pk",
      columns: [table.userId, table.conversationId],
    }),
    uniqueIndex("user_conversation_pins_user_position_uidx").on(
      table.tenantId,
      table.userId,
      table.position,
    ),
    index("user_conversation_pins_tenant_user_idx").on(
      table.tenantId,
      table.userId,
    ),
    index("user_conversation_pins_conversation_idx").on(
      table.conversationId,
    ),
    check(
      "user_conversation_pins_position_check",
      sql`${table.position} between 0 and 7`,
    ),
  ],
);

export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    endpointHash: text("endpoint_hash").notNull(),
    p256dhKey: text("p256dh_key").notNull(),
    authKey: text("auth_key").notNull(),
    expirationTimeMs: integer("expiration_time_ms"),
    createdAt: text("created_at").notNull().default(isoNow),
    updatedAt: text("updated_at").notNull().default(isoNow),
  },
  (table) => [
    uniqueIndex("push_subscriptions_endpoint_hash_uidx").on(
      table.endpointHash,
    ),
    index("push_subscriptions_tenant_user_updated_idx").on(
      table.tenantId,
      table.userId,
      table.updatedAt,
    ),
    index("push_subscriptions_expiration_idx").on(table.expirationTimeMs),
    check(
      "push_subscriptions_endpoint_length_check",
      sql`length(${table.endpoint}) between 12 and 2048`,
    ),
    check(
      "push_subscriptions_endpoint_hash_length_check",
      sql`length(${table.endpointHash}) = 64`,
    ),
    check(
      "push_subscriptions_p256dh_length_check",
      sql`length(${table.p256dhKey}) = 87`,
    ),
    check(
      "push_subscriptions_auth_length_check",
      sql`length(${table.authKey}) = 22`,
    ),
  ],
);

export const notificationPreferences = sqliteTable(
  "notification_preferences",
  {
    tenantId: text("tenant_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    pushEnabled: integer("push_enabled", { mode: "boolean" })
      .notNull()
      .default(true),
    messageNotifications: integer("message_notifications", {
      mode: "boolean",
    })
      .notNull()
      .default(true),
    callNotifications: integer("call_notifications", { mode: "boolean" })
      .notNull()
      .default(true),
    showPreviews: integer("show_previews", { mode: "boolean" })
      .notNull()
      .default(false),
    soundEnabled: integer("sound_enabled", { mode: "boolean" })
      .notNull()
      .default(true),
    updatedAt: text("updated_at").notNull().default(isoNow),
  },
  (table) => [
    primaryKey({
      name: "notification_preferences_pk",
      columns: [table.tenantId, table.userId],
    }),
    index("notification_preferences_user_idx").on(table.userId),
    check(
      "notification_preferences_booleans_check",
      sql`${table.pushEnabled} in (0, 1)
        and ${table.messageNotifications} in (0, 1)
        and ${table.callNotifications} in (0, 1)
        and ${table.showPreviews} in (0, 1)
        and ${table.soundEnabled} in (0, 1)`,
    ),
  ],
);

export const conversationNotificationPreferences = sqliteTable(
  "conversation_notification_preferences",
  {
    tenantId: text("tenant_id").notNull(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mode: text("mode", { enum: ["all", "mentions", "muted"] })
      .notNull()
      .default("all"),
    callNotifications: integer("call_notifications", { mode: "boolean" })
      .notNull()
      .default(true),
    mutedUntil: text("muted_until"),
    updatedAt: text("updated_at").notNull().default(isoNow),
  },
  (table) => [
    primaryKey({
      name: "conversation_notification_preferences_pk",
      columns: [table.conversationId, table.userId],
    }),
    index("conversation_notification_preferences_tenant_user_idx").on(
      table.tenantId,
      table.userId,
    ),
    index("conversation_notification_preferences_conversation_idx").on(
      table.conversationId,
    ),
    check(
      "conversation_notification_preferences_mode_check",
      sql`${table.mode} in ('all', 'mentions', 'muted')`,
    ),
    check(
      "conversation_notification_preferences_calls_check",
      sql`${table.callNotifications} in (0, 1)`,
    ),
  ],
);

export const invitations = sqliteTable(
  "invitations",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    conversationId: text("conversation_id").references(
      () => conversations.id,
      { onDelete: "cascade" },
    ),
    email: text("email").notNull(),
    displayName: text("display_name"),
    tenantRole: text("tenant_role", {
      enum: ["admin", "manager", "member", "auditor", "guest"],
    })
      .notNull()
      .default("member"),
    memberRole: text("member_role", {
      enum: ["admin", "member", "guest"],
    })
      .notNull()
      .default("member"),
    accountType: text("account_type", {
      enum: ["internal", "customer"],
    })
      .notNull()
      .default("internal"),
    tokenHash: text("token_hash").notNull(),
    status: text("status", {
      enum: ["pending", "accepted", "revoked", "expired"],
    })
      .notNull()
      .default("pending"),
    invitedBy: text("invited_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    acceptedBy: text("accepted_by").references(() => users.id, {
      onDelete: "set null",
    }),
    expiresAt: text("expires_at").notNull(),
    acceptedAt: text("accepted_at"),
    revokedAt: text("revoked_at"),
    createdAt: text("created_at").notNull().default(isoNow),
    updatedAt: text("updated_at").notNull().default(isoNow),
  },
  (table) => [
    uniqueIndex("invitations_token_hash_uidx").on(table.tokenHash),
    index("invitations_tenant_status_created_idx").on(
      table.tenantId,
      table.status,
      table.createdAt,
    ),
    index("invitations_tenant_email_idx").on(table.tenantId, table.email),
    index("invitations_conversation_idx").on(table.conversationId),
    check(
      "invitations_tenant_role_check",
      sql`${table.tenantRole} in ('admin', 'manager', 'member', 'auditor', 'guest')`,
    ),
    check(
      "invitations_member_role_check",
      sql`${table.memberRole} in ('admin', 'member', 'guest')`,
    ),
    check(
      "invitations_account_type_check",
      sql`${table.accountType} in ('internal', 'customer')`,
    ),
    check(
      "invitations_status_check",
      sql`${table.status} in ('pending', 'accepted', 'revoked', 'expired')`,
    ),
  ],
);

export const mediaObjects = sqliteTable(
  "media_objects",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    uploaderId: text("uploader_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    objectKey: text("object_key").notNull(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),
    purpose: text("purpose", {
      enum: ["voice", "video-message", "attachment"],
    })
      .notNull()
      .default("attachment"),
    durationMs: integer("duration_ms"),
    status: text("status", { enum: ["available", "deleted"] })
      .notNull()
      .default("available"),
    createdAt: text("created_at").notNull().default(isoNow),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    uniqueIndex("media_objects_object_key_uidx").on(table.objectKey),
    index("media_objects_tenant_conversation_idx").on(
      table.tenantId,
      table.conversationId,
      table.createdAt,
    ),
    index("media_objects_uploader_idx").on(
      table.tenantId,
      table.uploaderId,
    ),
    check("media_objects_size_check", sql`${table.size} > 0`),
    check(
      "media_objects_purpose_check",
      sql`${table.purpose} in ('voice', 'video-message', 'attachment')`,
    ),
    check(
      "media_objects_status_check",
      sql`${table.status} in ('available', 'deleted')`,
    ),
  ],
);

export const calls = sqliteTable(
  "calls",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    mode: text("mode", { enum: ["audio", "video"] }).notNull(),
    status: text("status", {
      enum: ["ringing", "active", "ended", "expired"],
    })
      .notNull()
      .default("ringing"),
    activeKey: text("active_key").default("active"),
    clientNonce: text("client_nonce").notNull(),
    requestHash: text("request_hash").notNull(),
    createdAt: text("created_at").notNull().default(isoNow),
    joinedAt: text("joined_at"),
    endedAt: text("ended_at"),
    expiresAt: text("expires_at").notNull(),
    updatedAt: text("updated_at").notNull().default(isoNow),
  },
  (table) => [
    uniqueIndex("calls_conversation_active_uidx").on(
      table.tenantId,
      table.conversationId,
      table.activeKey,
    ),
    uniqueIndex("calls_creator_nonce_uidx").on(
      table.tenantId,
      table.createdBy,
      table.clientNonce,
    ),
    index("calls_tenant_status_expiry_idx").on(
      table.tenantId,
      table.status,
      table.expiresAt,
    ),
    index("calls_active_expiry_idx").on(table.activeKey, table.expiresAt),
    index("calls_tenant_active_expiry_idx").on(
      table.tenantId,
      table.activeKey,
      table.expiresAt,
    ),
    check("calls_mode_check", sql`${table.mode} in ('audio', 'video')`),
    check(
      "calls_status_check",
      sql`${table.status} in ('ringing', 'active', 'ended', 'expired')`,
    ),
    check(
      "calls_active_key_check",
      sql`((${table.status} in ('ringing', 'active') and ${table.activeKey} = 'active') or (${table.status} in ('ended', 'expired') and ${table.activeKey} is null))`,
    ),
  ],
);

export const callParticipants = sqliteTable(
  "call_participants",
  {
    tenantId: text("tenant_id").notNull(),
    callId: text("call_id")
      .notNull()
      .references(() => calls.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    state: text("state", {
      enum: ["invited", "joined", "left"],
    }).notNull(),
    activeKey: text("active_key").default("active"),
    joinedAt: text("joined_at"),
    leftAt: text("left_at"),
    createdAt: text("created_at").notNull().default(isoNow),
    updatedAt: text("updated_at").notNull().default(isoNow),
  },
  (table) => [
    primaryKey({
      name: "call_participants_pk",
      columns: [table.callId, table.userId],
    }),
    uniqueIndex("call_participants_user_active_uidx").on(
      table.tenantId,
      table.userId,
      table.activeKey,
    ),
    index("call_participants_call_idx").on(table.tenantId, table.callId),
    check(
      "call_participants_state_check",
      sql`${table.state} in ('invited', 'joined', 'left')`,
    ),
    check(
      "call_participants_active_key_check",
      sql`((${table.state} in ('invited', 'joined') and ${table.activeKey} = 'active') or (${table.state} = 'left' and ${table.activeKey} is null))`,
    ),
  ],
);

export const callEvents = sqliteTable(
  "call_events",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    callId: text("call_id")
      .notNull()
      .references(() => calls.id, { onDelete: "cascade" }),
    fromUserId: text("from_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    toUserId: text("to_user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    eventType: text("event_type", {
      enum: [
        "call.started",
        "participant.joined",
        "call.ended",
        "signal.offer",
        "signal.answer",
        "signal.ice",
      ],
    }).notNull(),
    payloadJson: text("payload_json").notNull().default("{}"),
    createdAt: text("created_at").notNull().default(isoNow),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [
    index("call_events_tenant_call_cursor_idx").on(
      table.tenantId,
      table.callId,
      table.createdAt,
      table.id,
    ),
    index("call_events_expiry_idx").on(table.expiresAt),
    index("call_events_tenant_expiry_idx").on(
      table.tenantId,
      table.expiresAt,
    ),
    index("call_events_recipient_idx").on(
      table.tenantId,
      table.toUserId,
      table.createdAt,
    ),
    check(
      "call_events_type_check",
      sql`${table.eventType} in ('call.started', 'participant.joined', 'call.ended', 'signal.offer', 'signal.answer', 'signal.ice')`,
    ),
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
      enum: ["text", "system", "file", "voice", "video"],
    })
      .notNull()
      .default("text"),
    body: text("body").notNull(),
    replyToId: text("reply_to_id").references(
      (): AnySQLiteColumn => messages.id,
      { onDelete: "set null" },
    ),
    forwardedFromId: text("forwarded_from_id").references(
      (): AnySQLiteColumn => messages.id,
      { onDelete: "set null" },
    ),
    mediaId: text("media_id").references(() => mediaObjects.id, {
      onDelete: "set null",
    }),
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
    index("messages_forwarded_from_idx").on(table.forwardedFromId),
    index("messages_media_idx").on(table.mediaId),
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
      sql`${table.kind} in ('text', 'system', 'file', 'voice', 'video')`,
    ),
    check(
      "messages_status_check",
      sql`${table.status} in ('visible', 'edited', 'deleted', 'redacted')`,
    ),
  ],
);

export const conversationPins = sqliteTable(
  "conversation_pins",
  {
    tenantId: text("tenant_id").notNull(),
    conversationId: text("conversation_id")
      .primaryKey()
      .references(() => conversations.id, { onDelete: "cascade" }),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    pinnedBy: text("pinned_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    pinnedAt: text("pinned_at").notNull().default(isoNow),
  },
  (table) => [
    index("conversation_pins_tenant_idx").on(
      table.tenantId,
      table.conversationId,
    ),
    index("conversation_pins_message_idx").on(table.tenantId, table.messageId),
    index("conversation_pins_actor_idx").on(table.tenantId, table.pinnedBy),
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

export const notificationOutbox = sqliteTable(
  "notification_outbox",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    recipientUserId: text("recipient_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    eventKind: text("event_kind", { enum: ["message", "call"] }).notNull(),
    entityId: text("entity_id").notNull(),
    status: text("status", {
      enum: ["pending", "processing", "processed", "failed"],
    })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: text("available_at").notNull().default(isoNow),
    lockedAt: text("locked_at"),
    lockToken: text("lock_token"),
    processedAt: text("processed_at"),
    lastErrorCode: text("last_error_code"),
    createdAt: text("created_at").notNull().default(isoNow),
    updatedAt: text("updated_at").notNull().default(isoNow),
  },
  (table) => [
    uniqueIndex("notification_outbox_event_recipient_uidx").on(
      table.eventKind,
      table.entityId,
      table.recipientUserId,
    ),
    index("notification_outbox_dispatch_idx").on(
      table.status,
      table.availableAt,
      table.createdAt,
    ),
    index("notification_outbox_lock_idx").on(
      table.status,
      table.lockedAt,
    ),
    index("notification_outbox_recipient_idx").on(
      table.tenantId,
      table.recipientUserId,
      table.createdAt,
    ),
    check(
      "notification_outbox_event_kind_check",
      sql`${table.eventKind} in ('message', 'call')`,
    ),
    check(
      "notification_outbox_status_check",
      sql`${table.status} in ('pending', 'processing', 'processed', 'failed')`,
    ),
    check(
      "notification_outbox_attempts_check",
      sql`${table.attempts} between 0 and 10`,
    ),
    check(
      "notification_outbox_actor_recipient_check",
      sql`${table.actorUserId} is null or ${table.actorUserId} <> ${table.recipientUserId}`,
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

export const messageReports = sqliteTable(
  "message_reports",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    reporterId: text("reporter_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    reason: text("reason", {
      enum: ["spam", "harassment", "sensitive", "data_leak", "other"],
    }).notNull(),
    details: text("details"),
    status: text("status", {
      enum: ["open", "reviewing", "resolved", "dismissed"],
    })
      .notNull()
      .default("open"),
    resolution: text("resolution"),
    reviewedBy: text("reviewed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    clientNonce: text("client_nonce"),
    createdAt: text("created_at").notNull().default(isoNow),
    updatedAt: text("updated_at").notNull().default(isoNow),
    resolvedAt: text("resolved_at"),
  },
  (table) => [
    uniqueIndex("message_reports_reporter_message_uidx").on(
      table.reporterId,
      table.messageId,
    ),
    uniqueIndex("message_reports_nonce_uidx").on(
      table.tenantId,
      table.reporterId,
      table.clientNonce,
    ),
    index("message_reports_tenant_status_created_idx").on(
      table.tenantId,
      table.status,
      table.createdAt,
    ),
    index("message_reports_conversation_idx").on(table.conversationId),
    check(
      "message_reports_reason_check",
      sql`${table.reason} in ('spam', 'harassment', 'sensitive', 'data_leak', 'other')`,
    ),
    check(
      "message_reports_status_check",
      sql`${table.status} in ('open', 'reviewing', 'resolved', 'dismissed')`,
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

export const featureFlags = sqliteTable(
  "feature_flags",
  {
    tenantId: text("tenant_id").notNull(),
    key: text("key").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    description: text("description").notNull().default(""),
    updatedBy: text("updated_by").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedAt: text("updated_at").notNull().default(isoNow),
  },
  (table) => [
    primaryKey({
      name: "feature_flags_pk",
      columns: [table.tenantId, table.key],
    }),
    index("feature_flags_tenant_updated_idx").on(
      table.tenantId,
      table.updatedAt,
    ),
    check("feature_flags_enabled_check", sql`${table.enabled} in (0, 1)`),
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
export type AuthAccount = typeof authAccounts.$inferSelect;
export type AuthSession = typeof authSessions.$inferSelect;
export type OAuthFlow = typeof oauthFlows.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Member = typeof members.$inferSelect;
export type UserConversationPin = typeof userConversationPins.$inferSelect;
export type PushSubscription = typeof pushSubscriptions.$inferSelect;
export type NotificationPreference = typeof notificationPreferences.$inferSelect;
export type ConversationNotificationPreference =
  typeof conversationNotificationPreferences.$inferSelect;
export type NotificationOutboxEvent = typeof notificationOutbox.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Receipt = typeof receipts.$inferSelect;
export type MessageReaction = typeof messageReactions.$inferSelect;
export type Invitation = typeof invitations.$inferSelect;
export type MediaObject = typeof mediaObjects.$inferSelect;
export type Call = typeof calls.$inferSelect;
export type CallParticipant = typeof callParticipants.$inferSelect;
export type CallEvent = typeof callEvents.$inferSelect;
export type MessageReport = typeof messageReports.$inferSelect;
export type FeatureFlag = typeof featureFlags.$inferSelect;
export type OperationRequest = typeof operationRequests.$inferSelect;
