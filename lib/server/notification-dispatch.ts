import {
  sendWebPush,
  WebPushValidationError,
  type WebPushEnvironment,
  type WebPushSendResult,
} from "./web-push";

const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_LEASE_MS = 5 * 60 * 1000;
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;
const PROCESSED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

type NotificationEventKind = "message" | "call";

type OutboxRow = {
  id: string;
  tenantId: string;
  recipientUserId: string;
  conversationId: string;
  actorUserId: string | null;
  eventKind: NotificationEventKind;
  entityId: string;
  attempts: number;
  lockToken: string;
};

type DeliveryContext = {
  eventKind: NotificationEventKind;
  eventSubtype: string;
  eventBody: string | null;
  eventStatus: string;
  eventCreatedAt: string;
  actorDisplayName: string;
  recipientDisplayName: string;
  recipientEmail: string;
  securityLevel: "standard" | "confidential" | "restricted";
  pushEnabled: number;
  messageNotifications: number;
  callNotifications: number;
  showPreviews: number;
  soundEnabled: number;
  conversationMode: "all" | "mentions" | "muted";
  conversationCallNotifications: number;
  mutedUntil: string | null;
};

type StoredPushTarget = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  expirationTime: number | null;
};

type DeliveryOutcome =
  | { type: "delivered"; expiredSubscriptionsRemoved: number }
  | { type: "skipped"; code: string; expiredSubscriptionsRemoved: number }
  | {
      type: "retry";
      code: string;
      retryAfter: string | null;
      expiredSubscriptionsRemoved: number;
    }
  | { type: "failed"; code: string; expiredSubscriptionsRemoved: number };

export type NotificationDispatchSummary = {
  claimed: number;
  delivered: number;
  skipped: number;
  retried: number;
  failed: number;
  expiredSubscriptionsRemoved: number;
};

type DispatchOptions = {
  batchSize?: number;
  maxAttempts?: number;
  leaseMs?: number;
  now?: number;
  fetchImpl?: typeof fetch;
};

export async function dispatchNotificationOutboxBatch(
  database: D1Database,
  environment: WebPushEnvironment,
  options: DispatchOptions = {},
): Promise<NotificationDispatchSummary> {
  const batchSize = boundedInteger(
    options.batchSize,
    DEFAULT_BATCH_SIZE,
    1,
    50,
    "batchSize",
  );
  const maxAttempts = boundedInteger(
    options.maxAttempts,
    DEFAULT_MAX_ATTEMPTS,
    1,
    10,
    "maxAttempts",
  );
  const leaseMs = boundedInteger(
    options.leaseMs,
    DEFAULT_LEASE_MS,
    30_000,
    60 * 60 * 1000,
    "leaseMs",
  );
  const nowMs = options.now ?? Date.now();
  if (!Number.isFinite(nowMs) || nowMs <= 0) {
    throw new TypeError("now must be a positive timestamp.");
  }

  const rows = await claimPendingRows(database, {
    batchSize,
    leaseMs,
    maxAttempts,
    nowMs,
  });
  const summary: NotificationDispatchSummary = {
    claimed: rows.length,
    delivered: 0,
    skipped: 0,
    retried: 0,
    failed: 0,
    expiredSubscriptionsRemoved: 0,
  };

  for (const row of rows) {
    let outcome: DeliveryOutcome;
    try {
      outcome = await deliverOutboxRow(
        database,
        row,
        environment,
        nowMs,
        options.fetchImpl,
      );
    } catch {
      outcome = {
        type: "retry",
        code: "UNEXPECTED_DELIVERY_ERROR",
        retryAfter: null,
        expiredSubscriptionsRemoved: 0,
      };
    }
    summary.expiredSubscriptionsRemoved +=
      outcome.expiredSubscriptionsRemoved;

    if (outcome.type === "delivered") {
      await markProcessed(database, row, nowMs, null);
      summary.delivered += 1;
      continue;
    }
    if (outcome.type === "skipped") {
      await markProcessed(database, row, nowMs, outcome.code);
      summary.skipped += 1;
      continue;
    }
    if (outcome.type === "failed" || row.attempts >= maxAttempts) {
      await markFailed(database, row, nowMs, outcome.code);
      summary.failed += 1;
      continue;
    }

    await releaseForRetry(
      database,
      row,
      nowMs,
      outcome.code,
      outcome.retryAfter,
    );
    summary.retried += 1;
  }

  await deleteOldProcessedRows(database, nowMs);
  return summary;
}

export function messageMentionsRecipient(
  body: string,
  displayName: string,
  email: string,
): boolean {
  const haystack = body.normalize("NFKC").toLocaleLowerCase();
  const normalizedName = displayName
    .normalize("NFKC")
    .replace(/\s+/gu, " ")
    .trim()
    .toLocaleLowerCase();
  const emailLocalPart = email
    .split("@", 1)[0]
    ?.normalize("NFKC")
    .trim()
    .toLocaleLowerCase();
  const candidates = new Set(
    [normalizedName, emailLocalPart]
      .filter((candidate): candidate is string => Boolean(candidate))
      .filter((candidate) => candidate.length <= 80),
  );

  return [...candidates].some((candidate) => {
    const mention = `@${candidate}`;
    let offset = haystack.indexOf(mention);
    while (offset >= 0) {
      const after = haystack[offset + mention.length];
      if (!after || /[\s.,!?;:()\[\]{}<>]/u.test(after)) return true;
      offset = haystack.indexOf(mention, offset + mention.length);
    }
    return false;
  });
}

async function claimPendingRows(
  database: D1Database,
  options: {
    batchSize: number;
    leaseMs: number;
    maxAttempts: number;
    nowMs: number;
  },
): Promise<OutboxRow[]> {
  const now = new Date(options.nowMs).toISOString();
  const staleBefore = new Date(options.nowMs - options.leaseMs).toISOString();
  const lockToken = `notification_lock_${crypto.randomUUID()}`;

  await database
    .prepare(
      `UPDATE notification_outbox
       SET status = 'pending',
           available_at = ?,
           locked_at = NULL,
           lock_token = NULL,
           last_error_code = 'STALE_LEASE_RECOVERED',
           updated_at = ?
       WHERE status = 'processing'
         AND locked_at IS NOT NULL
         AND locked_at <= ?`,
    )
    .bind(now, now, staleBefore)
    .run();

  await database
    .prepare(
      `UPDATE notification_outbox
       SET status = 'failed',
           processed_at = ?,
           locked_at = NULL,
           lock_token = NULL,
           last_error_code = 'MAX_ATTEMPTS_EXCEEDED',
           updated_at = ?
       WHERE status = 'pending' AND attempts >= ?`,
    )
    .bind(now, now, options.maxAttempts)
    .run();

  await database
    .prepare(
      `UPDATE notification_outbox
       SET status = 'processing',
           attempts = attempts + 1,
           locked_at = ?,
           lock_token = ?,
           last_error_code = NULL,
           updated_at = ?
       WHERE id IN (
         SELECT id
         FROM notification_outbox
         WHERE status = 'pending'
           AND available_at <= ?
           AND attempts < ?
         ORDER BY
           CASE event_kind WHEN 'call' THEN 0 ELSE 1 END,
           available_at,
           created_at,
           id
         LIMIT ?
       )
         AND status = 'pending'`,
    )
    .bind(
      now,
      lockToken,
      now,
      now,
      options.maxAttempts,
      options.batchSize,
    )
    .run();

  const result = await database
    .prepare(
      `SELECT
         id,
         tenant_id AS tenantId,
         recipient_user_id AS recipientUserId,
         conversation_id AS conversationId,
         actor_user_id AS actorUserId,
         event_kind AS eventKind,
         entity_id AS entityId,
         attempts,
         lock_token AS lockToken
       FROM notification_outbox
       WHERE status = 'processing' AND lock_token = ?
       ORDER BY created_at, id`,
    )
    .bind(lockToken)
    .all<OutboxRow>();
  return result.results.map((row) => ({
    ...row,
    attempts: Number(row.attempts),
  }));
}

async function deliverOutboxRow(
  database: D1Database,
  row: OutboxRow,
  environment: WebPushEnvironment,
  nowMs: number,
  fetchImpl: typeof fetch | undefined,
): Promise<DeliveryOutcome> {
  const context = await loadDeliveryContext(database, row);
  if (!context) return skipped("EVENT_OR_RECIPIENT_UNAVAILABLE");

  const activeMute =
    context.conversationMode === "muted" &&
    (!context.mutedUntil || Date.parse(context.mutedUntil) > nowMs);
  if (!asBoolean(context.pushEnabled)) {
    return skipped("PUSH_DISABLED");
  }
  if (activeMute) return skipped("CONVERSATION_MUTED");
  if (
    context.eventKind === "message" &&
    !asBoolean(context.messageNotifications)
  ) {
    return skipped("MESSAGE_NOTIFICATIONS_DISABLED");
  }
  if (
    context.eventKind === "call" &&
    (!asBoolean(context.callNotifications) ||
      !asBoolean(context.conversationCallNotifications))
  ) {
    return skipped("CALL_NOTIFICATIONS_DISABLED");
  }
  if (
    context.eventKind === "message" &&
    context.conversationMode === "mentions" &&
    !messageMentionsRecipient(
      context.eventBody ?? "",
      context.recipientDisplayName,
      context.recipientEmail,
    )
  ) {
    return skipped("RECIPIENT_NOT_MENTIONED");
  }
  if (
    (context.eventKind === "message" &&
      !["visible", "edited"].includes(context.eventStatus)) ||
    (context.eventKind === "call" &&
      !["ringing", "active"].includes(context.eventStatus))
  ) {
    return skipped("EVENT_NO_LONGER_ACTIVE");
  }

  const targets = await loadPushTargets(database, row, nowMs);
  if (targets.length === 0) return skipped("NO_ACTIVE_SUBSCRIPTION");

  const preview =
    asBoolean(context.showPreviews) && context.securityLevel === "standard";
  const pushInput = {
    kind: context.eventKind,
    url: `/?source=notification&conversation=${encodeURIComponent(row.conversationId)}`,
    tag:
      context.eventKind === "call"
        ? `dchat-call-${row.entityId}`
        : `dchat-conversation-${row.conversationId}`,
    timestamp: Date.parse(context.eventCreatedAt) || nowMs,
    renotify: context.eventKind === "call",
    silent: !asBoolean(context.soundEnabled),
    preview,
    title: context.actorDisplayName,
    body: notificationPreviewBody(context),
  } as const;

  let delivered = false;
  let retryable = false;
  let retryAfter: string | null = null;
  let terminalRejection = false;
  let expiredSubscriptionsRemoved = 0;

  for (const target of targets) {
    let result: WebPushSendResult;
    try {
      result = await sendWebPush(
        {
          endpoint: target.endpoint,
          expirationTime: target.expirationTime,
          keys: { p256dh: target.p256dh, auth: target.auth },
        },
        pushInput,
        environment,
        {
          ttlSeconds: context.eventKind === "call" ? 90 : 24 * 60 * 60,
          urgency: context.eventKind === "call" ? "high" : "normal",
          fetchImpl,
          now: nowMs,
        },
      );
    } catch (error) {
      if (isStoredSubscriptionError(error)) {
        await deletePushTarget(database, row, target.id);
        expiredSubscriptionsRemoved += 1;
        continue;
      }
      retryable = true;
      continue;
    }

    if (result.ok) {
      delivered = true;
      continue;
    }
    if (result.expired) {
      await deletePushTarget(database, row, target.id);
      expiredSubscriptionsRemoved += 1;
      continue;
    }
    if (result.retryable || result.status === 401 || result.status === 403) {
      retryable = true;
      retryAfter ??= result.retryAfter;
    } else {
      terminalRejection = true;
    }
  }

  if (delivered) {
    return { type: "delivered", expiredSubscriptionsRemoved };
  }
  if (retryable) {
    return {
      type: "retry",
      code: "PUSH_DELIVERY_RETRYABLE",
      retryAfter,
      expiredSubscriptionsRemoved,
    };
  }
  if (terminalRejection) {
    return {
      type: "failed",
      code: "PUSH_PROVIDER_REJECTED",
      expiredSubscriptionsRemoved,
    };
  }
  return skipped("NO_ACTIVE_SUBSCRIPTION", expiredSubscriptionsRemoved);
}

async function loadDeliveryContext(
  database: D1Database,
  row: OutboxRow,
): Promise<DeliveryContext | null> {
  const eventJoin =
    row.eventKind === "message"
      ? `INNER JOIN messages AS event
           ON event.id = outbox.entity_id
          AND event.tenant_id = outbox.tenant_id
          AND event.conversation_id = outbox.conversation_id
          AND event.sender_id = outbox.actor_user_id`
      : `INNER JOIN calls AS event
           ON event.id = outbox.entity_id
           AND event.tenant_id = outbox.tenant_id
           AND event.conversation_id = outbox.conversation_id
           AND event.created_by = outbox.actor_user_id
         INNER JOIN call_participants AS event_recipient
           ON event_recipient.tenant_id = outbox.tenant_id
          AND event_recipient.call_id = event.id
          AND event_recipient.user_id = outbox.recipient_user_id
          AND event_recipient.state = 'invited'`;
  const eventFields =
    row.eventKind === "message"
      ? `event.kind AS eventSubtype,
         event.body AS eventBody,
         event.status AS eventStatus,
         event.created_at AS eventCreatedAt`
      : `event.mode AS eventSubtype,
         NULL AS eventBody,
         event.status AS eventStatus,
         event.created_at AS eventCreatedAt`;

  return database
    .prepare(
      `SELECT
         outbox.event_kind AS eventKind,
         ${eventFields},
         actor.display_name AS actorDisplayName,
         recipient.display_name AS recipientDisplayName,
         recipient.email AS recipientEmail,
         conversation.security_level AS securityLevel,
         COALESCE(global_preferences.push_enabled, 1) AS pushEnabled,
         COALESCE(global_preferences.message_notifications, 1) AS messageNotifications,
         COALESCE(global_preferences.call_notifications, 1) AS callNotifications,
         COALESCE(global_preferences.show_previews, 0) AS showPreviews,
         COALESCE(global_preferences.sound_enabled, 1) AS soundEnabled,
         COALESCE(conversation_preferences.mode, 'all') AS conversationMode,
         COALESCE(conversation_preferences.call_notifications, 1) AS conversationCallNotifications,
         conversation_preferences.muted_until AS mutedUntil
       FROM notification_outbox AS outbox
       ${eventJoin}
       INNER JOIN conversations AS conversation
         ON conversation.id = outbox.conversation_id
        AND conversation.tenant_id = outbox.tenant_id
       INNER JOIN users AS actor
         ON actor.id = outbox.actor_user_id
        AND actor.tenant_id = outbox.tenant_id
       INNER JOIN users AS recipient
         ON recipient.id = outbox.recipient_user_id
        AND recipient.tenant_id = outbox.tenant_id
        AND recipient.status = 'active'
       INNER JOIN members AS membership
         ON membership.tenant_id = outbox.tenant_id
        AND membership.conversation_id = outbox.conversation_id
        AND membership.user_id = outbox.recipient_user_id
       LEFT JOIN notification_preferences AS global_preferences
         ON global_preferences.tenant_id = outbox.tenant_id
        AND global_preferences.user_id = outbox.recipient_user_id
       LEFT JOIN conversation_notification_preferences AS conversation_preferences
         ON conversation_preferences.tenant_id = outbox.tenant_id
        AND conversation_preferences.conversation_id = outbox.conversation_id
        AND conversation_preferences.user_id = outbox.recipient_user_id
       WHERE outbox.id = ?
         AND outbox.tenant_id = ?
         AND outbox.recipient_user_id = ?
         AND outbox.status = 'processing'
         AND outbox.lock_token = ?
         AND outbox.actor_user_id <> outbox.recipient_user_id
       LIMIT 1`,
    )
    .bind(row.id, row.tenantId, row.recipientUserId, row.lockToken)
    .first<DeliveryContext>();
}

async function loadPushTargets(
  database: D1Database,
  row: OutboxRow,
  nowMs: number,
): Promise<StoredPushTarget[]> {
  const result = await database
    .prepare(
      `SELECT
         id,
         endpoint,
         p256dh_key AS p256dh,
         auth_key AS auth,
         expiration_time_ms AS expirationTime
       FROM push_subscriptions
       WHERE tenant_id = ?
         AND user_id = ?
         AND (expiration_time_ms IS NULL OR expiration_time_ms > ?)
       ORDER BY updated_at DESC, id
       LIMIT 20`,
    )
    .bind(row.tenantId, row.recipientUserId, nowMs)
    .all<StoredPushTarget>();
  return result.results.map((target) => ({
    ...target,
    expirationTime:
      target.expirationTime === null ? null : Number(target.expirationTime),
  }));
}

async function deletePushTarget(
  database: D1Database,
  row: OutboxRow,
  subscriptionId: string,
): Promise<void> {
  await database
    .prepare(
      `DELETE FROM push_subscriptions
       WHERE id = ? AND tenant_id = ? AND user_id = ?`,
    )
    .bind(subscriptionId, row.tenantId, row.recipientUserId)
    .run();
}

async function markProcessed(
  database: D1Database,
  row: OutboxRow,
  nowMs: number,
  code: string | null,
): Promise<void> {
  const now = new Date(nowMs).toISOString();
  await database
    .prepare(
      `UPDATE notification_outbox
       SET status = 'processed',
           processed_at = ?,
           locked_at = NULL,
           lock_token = NULL,
           last_error_code = ?,
           updated_at = ?
       WHERE id = ? AND status = 'processing' AND lock_token = ?`,
    )
    .bind(now, code, now, row.id, row.lockToken)
    .run();
}

async function markFailed(
  database: D1Database,
  row: OutboxRow,
  nowMs: number,
  code: string,
): Promise<void> {
  const now = new Date(nowMs).toISOString();
  await database
    .prepare(
      `UPDATE notification_outbox
       SET status = 'failed',
           processed_at = ?,
           locked_at = NULL,
           lock_token = NULL,
           last_error_code = ?,
           updated_at = ?
       WHERE id = ? AND status = 'processing' AND lock_token = ?`,
    )
    .bind(now, safeErrorCode(code), now, row.id, row.lockToken)
    .run();
}

async function releaseForRetry(
  database: D1Database,
  row: OutboxRow,
  nowMs: number,
  code: string,
  retryAfter: string | null,
): Promise<void> {
  const now = new Date(nowMs).toISOString();
  const availableAt = new Date(
    retryTimestamp(nowMs, row.attempts, retryAfter),
  ).toISOString();
  await database
    .prepare(
      `UPDATE notification_outbox
       SET status = 'pending',
           available_at = ?,
           locked_at = NULL,
           lock_token = NULL,
           last_error_code = ?,
           updated_at = ?
       WHERE id = ? AND status = 'processing' AND lock_token = ?`,
    )
    .bind(availableAt, safeErrorCode(code), now, row.id, row.lockToken)
    .run();
}

async function deleteOldProcessedRows(
  database: D1Database,
  nowMs: number,
): Promise<void> {
  const cutoff = new Date(nowMs - PROCESSED_RETENTION_MS).toISOString();
  await database
    .prepare(
      `DELETE FROM notification_outbox
       WHERE status IN ('processed', 'failed')
         AND processed_at IS NOT NULL
         AND processed_at < ?`,
    )
    .bind(cutoff)
    .run();
}

function notificationPreviewBody(context: DeliveryContext): string {
  if (context.eventKind === "call") {
    return context.eventSubtype === "video"
      ? "Входящий видеозвонок"
      : "Входящий звонок";
  }
  if (context.eventSubtype === "voice") return "Голосовое сообщение";
  if (context.eventSubtype === "video") return "Видеосообщение";
  if (context.eventSubtype === "file" && !context.eventBody?.trim()) {
    return "Файл";
  }
  return context.eventBody?.trim() || "Новое сообщение";
}

function isStoredSubscriptionError(error: unknown): boolean {
  if (!(error instanceof WebPushValidationError)) return false;
  return [
    "INVALID_PUSH_SUBSCRIPTION",
    "INVALID_PUSH_ENDPOINT",
    "INVALID_BASE64URL_KEY",
    "INVALID_P256DH_KEY",
    "UNKNOWN_PUSH_FIELD",
  ].includes(error.code);
}

function skipped(
  code: string,
  expiredSubscriptionsRemoved = 0,
): DeliveryOutcome {
  return { type: "skipped", code, expiredSubscriptionsRemoved };
}

function retryTimestamp(
  nowMs: number,
  attempts: number,
  retryAfter: string | null,
): number {
  const providerDelay = parseRetryAfter(retryAfter, nowMs);
  if (providerDelay !== null) {
    return nowMs + Math.min(Math.max(providerDelay, 5_000), MAX_RETRY_DELAY_MS);
  }
  const exponentialDelay = Math.min(
    15_000 * 2 ** Math.max(0, attempts - 1),
    MAX_RETRY_DELAY_MS,
  );
  return nowMs + exponentialDelay;
}

function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (!value) return null;
  if (/^\d{1,7}$/u.test(value)) return Number(value) * 1000;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - nowMs) : null;
}

function asBoolean(value: number): boolean {
  return Number(value) === 1;
}

function safeErrorCode(value: string): string {
  const code = value.replace(/[^A-Z0-9_]/gu, "_").slice(0, 80);
  return code || "DELIVERY_ERROR";
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
  field: string,
): number {
  const normalized = value ?? fallback;
  if (
    !Number.isInteger(normalized) ||
    normalized < minimum ||
    normalized > maximum
  ) {
    throw new TypeError(`${field} must be between ${minimum} and ${maximum}.`);
  }
  return normalized;
}
