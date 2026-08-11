import { and, eq, sql } from "drizzle-orm";
import { getD1Binding, getDb } from "@/db";
import {
  auditLog,
  authSessions,
  conversations,
  featureFlags,
  messageReports,
  users,
  type FeatureFlag,
  type User,
} from "@/db/schema";
import { validateResourceId } from "./access";
import { requireTenantRole } from "./auth";
import {
  ApiError,
  optionalString,
  requiredString,
} from "./http";

const USER_ROLES = [
  "owner",
  "admin",
  "manager",
  "member",
  "auditor",
  "guest",
] as const;
const USER_STATUSES = ["active", "disabled"] as const;
const CHAT_STATUSES = ["active", "archived", "locked"] as const;
const CHAT_KINDS = ["direct", "group", "channel", "customer"] as const;
const REPORT_STATUSES = [
  "open",
  "reviewing",
  "resolved",
  "dismissed",
] as const;
const REPORT_REASONS = [
  "spam",
  "harassment",
  "sensitive",
  "data_leak",
  "other",
] as const;

const DEFAULT_FLAGS = [
  {
    key: "voice_messages",
    name: "Голосовые сообщения",
    enabled: true,
    description: "Запись и отправка голосовых сообщений",
  },
  {
    key: "video_messages",
    name: "Видеосообщения",
    enabled: true,
    description: "Круглые видеосообщения и видео-вложения",
  },
  {
    key: "calls",
    name: "Звонки",
    enabled: true,
    description: "Аудио- и видеозвонки между участниками",
  },
  {
    key: "external_guests",
    name: "Приглашения по ссылке",
    enabled: true,
    description: "Одноразовые приглашения пользователей в DChat",
  },
  {
    key: "message_forwarding",
    name: "Пересылка сообщений",
    enabled: true,
    description: "Пересылка сообщений между стандартными чатами",
  },
  {
    key: "crm_sync",
    name: "Синхронизация с CRM",
    enabled: false,
    description: "Передача событий чатов в CRM",
  },
] as const;

export function requireAdmin(viewer: User): void {
  requireTenantRole(viewer, ["owner", "admin"]);
  if (viewer.accountType !== "internal") {
    throw new ApiError(
      403,
      "ADMIN_FORBIDDEN",
      "The administration console is restricted to internal accounts.",
    );
  }
}

export async function getAdminOverview(viewer: User): Promise<{
  counts: {
    usersActive: number;
    usersDisabled: number;
    chatsActive: number;
    invitesPending: number;
    reportsOpen: number;
    messages24h: number;
  };
  featureFlags: AdminFeatureFlag[];
  recentAudit: AdminAuditEntry[];
}> {
  requireAdmin(viewer);
  const db = getD1Binding();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString();
  const now = new Date().toISOString();
  const [
    usersActive,
    usersDisabled,
    chatsActive,
    invitesPending,
    reportsOpen,
    messages24h,
    featureFlagPage,
    auditPage,
  ] = await Promise.all([
    count(
      `SELECT COUNT(*) AS value FROM users WHERE tenant_id = ? AND status = 'active'`,
      viewer.tenantId,
    ),
    count(
      `SELECT COUNT(*) AS value FROM users WHERE tenant_id = ? AND status = 'disabled'`,
      viewer.tenantId,
    ),
    count(
      `SELECT COUNT(*) AS value FROM conversations WHERE tenant_id = ? AND status = 'active'`,
      viewer.tenantId,
    ),
    count(
      `SELECT COUNT(*) AS value FROM invitations WHERE tenant_id = ? AND status = 'pending' AND expires_at > ?`,
      viewer.tenantId,
      now,
    ),
    count(
      `SELECT COUNT(*) AS value FROM message_reports WHERE tenant_id = ? AND status IN ('open','reviewing')`,
      viewer.tenantId,
    ),
    count(
      `SELECT COUNT(*) AS value FROM messages WHERE tenant_id = ? AND created_at >= ?`,
      viewer.tenantId,
      since,
    ),
    listFeatureFlags(viewer),
    listAdminAudit(viewer, { limit: 8 }),
  ]);
  void db;
  return {
    counts: {
      usersActive,
      usersDisabled,
      chatsActive,
      invitesPending,
      reportsOpen,
      messages24h,
    },
    featureFlags: featureFlagPage,
    recentAudit: auditPage.entries,
  };
}

export type AdminUser = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  role: User["role"];
  accountType: User["accountType"];
  status: User["status"];
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export async function listAdminUsers(
  viewer: User,
  options: ListOptions & { status?: string | null; role?: string | null },
): Promise<{ users: AdminUser[]; cursor: string | null }> {
  requireAdmin(viewer);
  const status = options.status
    ? parseEnum(options.status, "status", ["active", "invited", "disabled"] as const)
    : null;
  const role = options.role
    ? parseEnum(options.role, "role", USER_ROLES)
    : null;
  const query = normalizeQuery(options.query);
  const cursor = options.cursor ? decodeCursor(options.cursor) : null;
  const pattern = `%${escapeLike(query)}%`;
  const result = await getD1Binding()
    .prepare(
      `SELECT
         id,
         email,
         display_name AS displayName,
         avatar_url AS avatarUrl,
         role,
         account_type AS accountType,
         status,
         last_seen_at AS lastSeenAt,
         created_at AS createdAt,
         updated_at AS updatedAt
       FROM users
       WHERE tenant_id = ?
         AND (? IS NULL OR status = ?)
         AND (? IS NULL OR role = ?)
         AND (
           ? = ''
           OR lower(display_name) LIKE ? ESCAPE '\\'
           OR lower(email) LIKE ? ESCAPE '\\'
         )
         AND (
           ? IS NULL
           OR created_at < ?
           OR (created_at = ? AND id < ?)
         )
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
    )
    .bind(
      viewer.tenantId,
      status,
      status,
      role,
      role,
      query,
      pattern,
      pattern,
      cursor?.createdAt ?? null,
      cursor?.createdAt ?? null,
      cursor?.createdAt ?? null,
      cursor?.id ?? null,
      options.limit + 1,
    )
    .all<AdminUser>();
  return paginate(result.results, options.limit, (row) => ({
    createdAt: row.createdAt,
    id: row.id,
  }), "users");
}

export async function updateAdminUser(
  viewer: User,
  userId: string,
  input: Record<string, unknown>,
  requestId: string,
): Promise<AdminUser> {
  requireAdmin(viewer);
  validateResourceId(userId, "userId");
  const db = getDb();
  const [target] = await db
    .select()
    .from(users)
    .where(
      and(eq(users.id, userId), eq(users.tenantId, viewer.tenantId)),
    )
    .limit(1);
  if (!target) {
    throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
  }
  if (target.id === viewer.id) {
    throw new ApiError(
      409,
      "SELF_ADMIN_CHANGE_FORBIDDEN",
      "Use a second owner account to change your own administrative access.",
    );
  }
  const role =
    input.role === undefined
      ? target.role
      : parseEnum(input.role, "role", USER_ROLES);
  const status =
    input.status === undefined
      ? target.status
      : parseEnum(input.status, "status", USER_STATUSES);
  if (input.role === undefined && input.status === undefined) {
    throw new ApiError(
      400,
      "INVALID_BODY",
      "At least one of role or status is required.",
    );
  }
  if (
    viewer.role !== "owner" &&
    (input.role !== undefined ||
      target.role === "owner" ||
      target.role === "admin")
  ) {
    throw new ApiError(
      403,
      "OWNER_REQUIRED",
      "Only a workspace owner can change roles or manage administrators.",
    );
  }
  if (role === "owner" && viewer.role !== "owner") {
    throw new ApiError(
      403,
      "OWNER_REQUIRED",
      "Only a workspace owner can promote another owner.",
    );
  }
  const now = new Date().toISOString();
  const updateResult = await getD1Binding()
    .prepare(
      `UPDATE users
       SET role = ?, status = ?, updated_at = ?
       WHERE id = ?
         AND tenant_id = ?
         AND role = ?
         AND status = ?
         AND (
           NOT (
             users.role = 'owner'
             AND users.status = 'active'
             AND (? <> 'owner' OR ? <> 'active')
           )
           OR EXISTS (
             SELECT 1
             FROM users AS owner_guard
             WHERE owner_guard.tenant_id = users.tenant_id
               AND owner_guard.id <> users.id
               AND owner_guard.role = 'owner'
               AND owner_guard.status = 'active'
           )
         )`,
    )
    .bind(
      role,
      status,
      now,
      target.id,
      viewer.tenantId,
      target.role,
      target.status,
      role,
      status,
    )
    .run();
  if (Number(updateResult.meta.changes ?? 0) !== 1) {
    const current = await getDb().query.users.findFirst({
      where: and(eq(users.id, target.id), eq(users.tenantId, viewer.tenantId)),
    });
    if (
      current?.role === "owner" &&
      current.status === "active" &&
      (role !== "owner" || status !== "active")
    ) {
      throw new ApiError(
        409,
        "LAST_OWNER_PROTECTED",
        "The last active workspace owner cannot be disabled or demoted.",
      );
    }
    throw new ApiError(
      409,
      "ADMIN_CHANGE_CONFLICT",
      "The account changed concurrently. Reload the administration console and retry.",
    );
  }

  const auditWrite = db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "admin.user.update",
      entityType: "user",
      entityId: target.id,
      metadataJson: JSON.stringify({
        requestId,
        before: { role: target.role, status: target.status },
        after: { role, status },
      }),
      occurredAt: now,
    });
  if (status === "disabled") {
    await db.batch([
      auditWrite,
      db
        .update(authSessions)
        .set({ revokedAt: now })
        .where(
          and(
            eq(authSessions.userId, target.id),
            sql`${authSessions.revokedAt} is null`,
          ),
        ),
    ]);
  } else {
    await auditWrite;
  }
  return {
    ...toAdminUser(target),
    role,
    status,
    updatedAt: now,
  };
}

export type AdminChat = {
  id: string;
  title: string;
  kind: string;
  roomType: "chat" | "meeting";
  status: string;
  securityLevel: string;
  memberCount: number;
  messageCount: number;
  lastMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export async function listAdminChats(
  viewer: User,
  options: ListOptions & { status?: string | null; kind?: string | null },
): Promise<{ chats: AdminChat[]; cursor: string | null }> {
  requireAdmin(viewer);
  const status = options.status
    ? parseEnum(options.status, "status", CHAT_STATUSES)
    : null;
  const kind = options.kind
    ? parseEnum(options.kind, "kind", CHAT_KINDS)
    : null;
  const query = normalizeQuery(options.query);
  const pattern = `%${escapeLike(query)}%`;
  const cursor = options.cursor ? decodeCursor(options.cursor) : null;
  const result = await getD1Binding()
    .prepare(
      `SELECT
         c.id,
         c.title,
         c.kind,
         c.room_type AS roomType,
         c.status,
         c.security_level AS securityLevel,
         (SELECT COUNT(*) FROM members AS mm WHERE mm.tenant_id = c.tenant_id AND mm.conversation_id = c.id) AS memberCount,
         (SELECT COUNT(*) FROM messages AS msg WHERE msg.tenant_id = c.tenant_id AND msg.conversation_id = c.id) AS messageCount,
         c.last_message_at AS lastMessageAt,
         c.created_at AS createdAt,
         c.updated_at AS updatedAt
       FROM conversations AS c
       WHERE c.tenant_id = ?
         AND (? IS NULL OR c.status = ?)
         AND (? IS NULL OR c.kind = ?)
         AND (? = '' OR lower(c.title) LIKE ? ESCAPE '\\')
         AND (
           ? IS NULL
           OR c.created_at < ?
           OR (c.created_at = ? AND c.id < ?)
         )
       ORDER BY c.created_at DESC, c.id DESC
       LIMIT ?`,
    )
    .bind(
      viewer.tenantId,
      status,
      status,
      kind,
      kind,
      query,
      pattern,
      cursor?.createdAt ?? null,
      cursor?.createdAt ?? null,
      cursor?.createdAt ?? null,
      cursor?.id ?? null,
      options.limit + 1,
    )
    .all<AdminChat>();
  const normalized = result.results.map((row) => ({
    ...row,
    memberCount: Number(row.memberCount),
    messageCount: Number(row.messageCount),
  }));
  return paginate(
    normalized,
    options.limit,
    (row) => ({ createdAt: row.createdAt, id: row.id }),
    "chats",
  );
}

export async function updateAdminChat(
  viewer: User,
  conversationId: string,
  input: Record<string, unknown>,
  requestId: string,
): Promise<AdminChat> {
  requireAdmin(viewer);
  validateResourceId(conversationId, "conversationId");
  const status = parseEnum(input.status, "status", CHAT_STATUSES);
  const db = getDb();
  const [chat] = await db
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.tenantId, viewer.tenantId),
      ),
    )
    .limit(1);
  if (!chat) {
    throw new ApiError(404, "CHAT_NOT_FOUND", "Chat not found.");
  }
  const now = new Date().toISOString();
  await db.batch([
    db
      .update(conversations)
      .set({ status, updatedAt: now })
      .where(
        and(
          eq(conversations.id, chat.id),
          eq(conversations.tenantId, viewer.tenantId),
        ),
      ),
    db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "admin.chat.status",
      entityType: "conversation",
      entityId: chat.id,
      conversationId: chat.id,
      metadataJson: JSON.stringify({
        requestId,
        before: chat.status,
        after: status,
      }),
      occurredAt: now,
    }),
  ]);
  const counts = await getD1Binding()
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM members WHERE tenant_id = ? AND conversation_id = ?) AS memberCount,
         (SELECT COUNT(*) FROM messages WHERE tenant_id = ? AND conversation_id = ?) AS messageCount`,
    )
    .bind(viewer.tenantId, chat.id, viewer.tenantId, chat.id)
    .first<{ memberCount: number; messageCount: number }>();
  return {
    id: chat.id,
    title: chat.title,
    kind: chat.kind,
    roomType: chat.roomType,
    status,
    securityLevel: chat.securityLevel,
    memberCount: Number(counts?.memberCount ?? 0),
    messageCount: Number(counts?.messageCount ?? 0),
    lastMessageAt: chat.lastMessageAt,
    createdAt: chat.createdAt,
    updatedAt: now,
  };
}

export type AdminReport = {
  id: string;
  reason: string;
  details: string | null;
  status: string;
  resolution: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  message: {
    id: string;
    body: string;
    conversationId: string;
    senderId: string;
    createdAt: string;
  };
  reporter: {
    id: string;
    displayName: string;
    email: string;
  };
};

type AdminReportRow = Omit<AdminReport, "message" | "reporter"> & {
  messageId: string;
  messageBody: string;
  conversationId: string;
  senderId: string;
  messageCreatedAt: string;
  reporterId: string;
  reporterName: string;
  reporterEmail: string;
};

export async function listAdminReports(
  viewer: User,
  options: ListOptions & { status?: string | null; reason?: string | null },
): Promise<{ reports: AdminReport[]; cursor: string | null }> {
  requireAdmin(viewer);
  const status = options.status
    ? parseEnum(options.status, "status", REPORT_STATUSES)
    : null;
  const reason = options.reason
    ? parseEnum(options.reason, "reason", REPORT_REASONS)
    : null;
  const cursor = options.cursor ? decodeCursor(options.cursor) : null;
  const result = await getD1Binding()
    .prepare(
      `SELECT
         r.id,
         r.reason,
         r.details,
         r.status,
         r.resolution,
         r.created_at AS createdAt,
         r.updated_at AS updatedAt,
         r.resolved_at AS resolvedAt,
         m.id AS messageId,
         m.body AS messageBody,
         m.conversation_id AS conversationId,
         m.sender_id AS senderId,
         m.created_at AS messageCreatedAt,
         u.id AS reporterId,
         u.display_name AS reporterName,
         u.email AS reporterEmail
       FROM message_reports AS r
       INNER JOIN messages AS m
         ON m.tenant_id = r.tenant_id
        AND m.id = r.message_id
       INNER JOIN users AS u
         ON u.tenant_id = r.tenant_id
        AND u.id = r.reporter_id
       WHERE r.tenant_id = ?
         AND (? IS NULL OR r.status = ?)
         AND (? IS NULL OR r.reason = ?)
         AND (
           ? IS NULL
           OR r.created_at < ?
           OR (r.created_at = ? AND r.id < ?)
         )
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT ?`,
    )
    .bind(
      viewer.tenantId,
      status,
      status,
      reason,
      reason,
      cursor?.createdAt ?? null,
      cursor?.createdAt ?? null,
      cursor?.createdAt ?? null,
      cursor?.id ?? null,
      options.limit + 1,
    )
    .all<AdminReportRow>();
  const rows = result.results.map(toAdminReport);
  return paginate(
    rows,
    options.limit,
    (row) => ({ createdAt: row.createdAt, id: row.id }),
    "reports",
  );
}

export async function updateAdminReport(
  viewer: User,
  reportId: string,
  input: Record<string, unknown>,
  requestId: string,
): Promise<AdminReport> {
  requireAdmin(viewer);
  validateResourceId(reportId, "reportId");
  const status = parseEnum(input.status, "status", [
    "reviewing",
    "resolved",
    "dismissed",
  ] as const);
  const requestedResolution = optionalString(input.resolution, "resolution", {
    max: 1_000,
  });
  const resolution =
    requestedResolution ??
    (status === "resolved" || status === "dismissed"
      ? "Решение принято администратором"
      : null);
  const db = getDb();
  const [report] = await db
    .select()
    .from(messageReports)
    .where(
      and(
        eq(messageReports.id, reportId),
        eq(messageReports.tenantId, viewer.tenantId),
      ),
    )
    .limit(1);
  if (!report) {
    throw new ApiError(404, "REPORT_NOT_FOUND", "Report not found.");
  }
  const now = new Date().toISOString();
  const resolvedAt =
    status === "resolved" || status === "dismissed" ? now : null;
  await db.batch([
    db
      .update(messageReports)
      .set({
        status,
        resolution,
        reviewedBy: viewer.id,
        updatedAt: now,
        resolvedAt,
      })
      .where(
        and(
          eq(messageReports.id, report.id),
          eq(messageReports.tenantId, viewer.tenantId),
        ),
      ),
    db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "admin.report.update",
      entityType: "message_report",
      entityId: report.id,
      conversationId: report.conversationId,
      metadataJson: JSON.stringify({
        requestId,
        before: report.status,
        after: status,
      }),
      occurredAt: now,
    }),
  ]);
  const refreshed = await getAdminReportById(viewer, report.id);
  return refreshed;
}

export type AdminFeatureFlag = {
  key: string;
  name: string;
  description: string;
  enabled: boolean;
  scope: "tenant";
  updatedAt: string | null;
  updatedBy: string | null;
};

export async function listFeatureFlags(
  viewer: User,
): Promise<AdminFeatureFlag[]> {
  requireAdmin(viewer);
  const rows = await getDb()
    .select()
    .from(featureFlags)
    .where(eq(featureFlags.tenantId, viewer.tenantId));
  const saved = new Map(rows.map((row) => [row.key, row]));
  return DEFAULT_FLAGS.map((definition) =>
    toAdminFeatureFlag(definition, saved.get(definition.key)),
  );
}

export async function updateFeatureFlag(
  viewer: User,
  key: string,
  input: Record<string, unknown>,
  requestId: string,
): Promise<AdminFeatureFlag> {
  requireAdmin(viewer);
  if (!/^[a-z][a-z0-9._-]{1,63}$/u.test(key)) {
    throw new ApiError(400, "INVALID_FLAG_KEY", "Feature flag key is invalid.");
  }
  const definition = DEFAULT_FLAGS.find((flag) => flag.key === key);
  if (!definition) {
    throw new ApiError(404, "FEATURE_FLAG_NOT_FOUND", "Feature flag not found.");
  }
  if (typeof input.enabled !== "boolean") {
    throw new ApiError(400, "INVALID_FIELD", "enabled must be a boolean.");
  }
  const now = new Date().toISOString();
  const row = {
    tenantId: viewer.tenantId,
    key,
    enabled: input.enabled,
    description: definition.description,
    updatedBy: viewer.id,
    updatedAt: now,
  } satisfies typeof featureFlags.$inferInsert;
  const db = getDb();
  await db.batch([
    db
      .insert(featureFlags)
      .values(row)
      .onConflictDoUpdate({
        target: [featureFlags.tenantId, featureFlags.key],
        set: {
          enabled: input.enabled,
          description: definition.description,
          updatedBy: viewer.id,
          updatedAt: now,
        },
      }),
    db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "admin.feature_flag.update",
      entityType: "feature_flag",
      entityId: key,
      metadataJson: JSON.stringify({
        requestId,
        enabled: input.enabled,
      }),
      occurredAt: now,
    }),
  ]);
  return toAdminFeatureFlag(definition, row as FeatureFlag);
}

export type AdminAuditEntry = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  conversationId: string | null;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  occurredAt: string;
  metadata: Record<string, unknown>;
};

type AdminAuditRow = Omit<AdminAuditEntry, "metadata"> & {
  metadataJson: string;
};

export async function listAdminAudit(
  viewer: User,
  options: ListOptions & { action?: string | null; actorId?: string | null },
): Promise<{ entries: AdminAuditEntry[]; cursor: string | null }> {
  requireAdmin(viewer);
  const action = options.action
    ? requiredString(options.action, "action", { max: 100 })
    : null;
  const actorId = options.actorId
    ? validateResourceId(options.actorId, "actorId")
    : null;
  const cursor = options.cursor ? decodeCursor(options.cursor) : null;
  const result = await getD1Binding()
    .prepare(
      `SELECT
         a.id,
         a.action,
         a.entity_type AS entityType,
         a.entity_id AS entityId,
         a.conversation_id AS conversationId,
         a.actor_id AS actorId,
         u.display_name AS actorName,
         u.email AS actorEmail,
         a.metadata_json AS metadataJson,
         a.occurred_at AS occurredAt
       FROM audit_log AS a
       LEFT JOIN users AS u
         ON u.tenant_id = a.tenant_id
        AND u.id = a.actor_id
       WHERE a.tenant_id = ?
         AND (? IS NULL OR a.action = ?)
         AND (? IS NULL OR a.actor_id = ?)
         AND (
           ? IS NULL
           OR a.occurred_at < ?
           OR (a.occurred_at = ? AND a.id < ?)
         )
       ORDER BY a.occurred_at DESC, a.id DESC
       LIMIT ?`,
    )
    .bind(
      viewer.tenantId,
      action,
      action,
      actorId,
      actorId,
      cursor?.createdAt ?? null,
      cursor?.createdAt ?? null,
      cursor?.createdAt ?? null,
      cursor?.id ?? null,
      options.limit + 1,
    )
    .all<AdminAuditRow>();
  const rows = result.results.map(({ metadataJson, ...row }) => ({
    ...row,
    metadata: parseMetadata(metadataJson),
  }));
  return paginate(
    rows,
    options.limit,
    (row) => ({ createdAt: row.occurredAt, id: row.id }),
    "entries",
  );
}

export type ListOptions = {
  query?: string;
  limit: number;
  cursor?: string | null;
};

export function parseListLimit(value: string | null, fallback = 30): number {
  if (value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new ApiError(
      400,
      "INVALID_LIMIT",
      "limit must be an integer between 1 and 100.",
    );
  }
  return parsed;
}

async function getAdminReportById(
  viewer: User,
  reportId: string,
): Promise<AdminReport> {
  const row = await getD1Binding()
    .prepare(
      `SELECT
         r.id,
         r.reason,
         r.details,
         r.status,
         r.resolution,
         r.created_at AS createdAt,
         r.updated_at AS updatedAt,
         r.resolved_at AS resolvedAt,
         m.id AS messageId,
         m.body AS messageBody,
         m.conversation_id AS conversationId,
         m.sender_id AS senderId,
         m.created_at AS messageCreatedAt,
         u.id AS reporterId,
         u.display_name AS reporterName,
         u.email AS reporterEmail
       FROM message_reports AS r
       INNER JOIN messages AS m
         ON m.tenant_id = r.tenant_id
        AND m.id = r.message_id
       INNER JOIN users AS u
         ON u.tenant_id = r.tenant_id
        AND u.id = r.reporter_id
       WHERE r.tenant_id = ? AND r.id = ?
       LIMIT 1`,
    )
    .bind(viewer.tenantId, reportId)
    .first<AdminReportRow>();
  if (!row) {
    throw new ApiError(404, "REPORT_NOT_FOUND", "Report not found.");
  }
  return toAdminReport(row);
}

function toAdminReport(row: AdminReportRow): AdminReport {
  return {
    id: row.id,
    reason: row.reason,
    details: row.details,
    status: row.status,
    resolution: row.resolution,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    resolvedAt: row.resolvedAt,
    message: {
      id: row.messageId,
      body: row.messageBody,
      conversationId: row.conversationId,
      senderId: row.senderId,
      createdAt: row.messageCreatedAt,
    },
    reporter: {
      id: row.reporterId,
      displayName: row.reporterName,
      email: row.reporterEmail,
    },
  };
}

function toAdminUser(user: User): AdminUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    role: user.role,
    accountType: user.accountType,
    status: user.status,
    lastSeenAt: user.lastSeenAt,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function toAdminFeatureFlag(
  definition: (typeof DEFAULT_FLAGS)[number],
  saved?: FeatureFlag,
): AdminFeatureFlag {
  return {
    key: definition.key,
    name: definition.name,
    description: definition.description,
    enabled: saved?.enabled ?? definition.enabled,
    scope: "tenant",
    updatedAt: saved?.updatedAt ?? null,
    updatedBy: saved?.updatedBy ?? null,
  };
}

async function count(query: string, ...bindings: unknown[]): Promise<number> {
  const row = await getD1Binding()
    .prepare(query)
    .bind(...bindings)
    .first<{ value: number }>();
  return Number(row?.value ?? 0);
}

function normalizeQuery(value: string | undefined): string {
  const normalized = value?.trim().toLocaleLowerCase("en-US") ?? "";
  if (normalized.length > 100) {
    throw new ApiError(400, "INVALID_QUERY", "q must not exceed 100 characters.");
  }
  return normalized;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (part) => `\\${part}`);
}

function parseEnum<const T extends readonly string[]>(
  value: unknown,
  field: string,
  values: T,
): T[number] {
  const parsed = requiredString(value, field, { max: 40 });
  if (!values.includes(parsed)) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      `${field} has an unsupported value.`,
    );
  }
  return parsed as T[number];
}

function encodeCursor(value: { createdAt: string; id: string }): string {
  return btoa(JSON.stringify([value.createdAt, value.id]));
}

function decodeCursor(value: string): { createdAt: string; id: string } {
  try {
    const parsed: unknown = JSON.parse(atob(value));
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string"
    ) {
      return { createdAt: parsed[0], id: parsed[1] };
    }
  } catch {
    // Stable API error below.
  }
  throw new ApiError(400, "INVALID_CURSOR", "cursor is invalid.");
}

function paginate<T>(
  rows: T[],
  limit: number,
  cursorFor: (row: T) => { createdAt: string; id: string },
  key: "users",
): { users: T[]; cursor: string | null };
function paginate<T>(
  rows: T[],
  limit: number,
  cursorFor: (row: T) => { createdAt: string; id: string },
  key: "chats",
): { chats: T[]; cursor: string | null };
function paginate<T>(
  rows: T[],
  limit: number,
  cursorFor: (row: T) => { createdAt: string; id: string },
  key: "reports",
): { reports: T[]; cursor: string | null };
function paginate<T>(
  rows: T[],
  limit: number,
  cursorFor: (row: T) => { createdAt: string; id: string },
  key: "entries",
): { entries: T[]; cursor: string | null };
function paginate<T>(
  rows: T[],
  limit: number,
  cursorFor: (row: T) => { createdAt: string; id: string },
  key: "users" | "chats" | "reports" | "entries",
): Record<string, T[] | string | null> {
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  return {
    [key]: page,
    cursor:
      hasMore && page.length
        ? encodeCursor(cursorFor(page[page.length - 1]!))
        : null,
  };
}

function parseMetadata(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
