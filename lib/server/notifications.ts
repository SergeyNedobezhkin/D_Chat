import { getD1Binding } from "@/db";
import type { User } from "@/db/schema";
import { requireConversationAccess } from "./access";
import { ApiError } from "./http";
import {
  normalizePushEndpoint,
  normalizeWebPushSubscription,
  resolveVapidConfig,
  WebPushValidationError,
  type NormalizedWebPushSubscription,
} from "./web-push";

const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 20;
const MAX_MUTE_DURATION_MS = 365 * 24 * 60 * 60 * 1000;

const GLOBAL_PREFERENCE_FIELDS = [
  "pushEnabled",
  "messageNotifications",
  "callNotifications",
  "showPreviews",
  "soundEnabled",
] as const;

const CONVERSATION_PREFERENCE_FIELDS = [
  "mode",
  "callNotifications",
  "mutedUntil",
] as const;

export type PublicPushSubscription = {
  id: string;
  expirationTime: number | null;
  createdAt: string;
  updatedAt: string;
};

export type NotificationPreferences = {
  pushEnabled: boolean;
  messageNotifications: boolean;
  callNotifications: boolean;
  showPreviews: boolean;
  soundEnabled: boolean;
  updatedAt: string | null;
};

export type ConversationNotificationPreferences = {
  conversationId: string;
  mode: "all" | "mentions" | "muted";
  callNotifications: boolean;
  mutedUntil: string | null;
  updatedAt: string | null;
};

export type PushDeliveryTarget = {
  id: string;
  tenantId: string;
  userId: string;
  subscription: NormalizedWebPushSubscription;
};

export function getPushPublicConfiguration(): {
  configured: boolean;
  publicKey: string | null;
} {
  try {
    const vapid = resolveVapidConfig({
      DCHAT_VAPID_PUBLIC_KEY: process.env.DCHAT_VAPID_PUBLIC_KEY,
      DCHAT_VAPID_PRIVATE_KEY: process.env.DCHAT_VAPID_PRIVATE_KEY,
      DCHAT_VAPID_SUBJECT: process.env.DCHAT_VAPID_SUBJECT,
    });
    return {
      configured: true,
      publicKey: vapid.publicKey,
    };
  } catch {
    return { configured: false, publicKey: null };
  }
}

export async function listViewerPushSubscriptions(
  viewer: User,
): Promise<PublicPushSubscription[]> {
  const result = await getD1Binding()
    .prepare(
      `SELECT
         id,
         expiration_time_ms AS expirationTime,
         created_at AS createdAt,
         updated_at AS updatedAt
       FROM push_subscriptions
       WHERE tenant_id = ?
         AND user_id = ?
         AND (expiration_time_ms IS NULL OR expiration_time_ms > ?)
       ORDER BY updated_at DESC, id`,
    )
    .bind(viewer.tenantId, viewer.id, Date.now())
    .all<{
      id: string;
      expirationTime: number | null;
      createdAt: string;
      updatedAt: string;
    }>();

  return result.results.map((row) => ({
    id: row.id,
    expirationTime:
      row.expirationTime === null ? null : Number(row.expirationTime),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

export async function registerPushSubscription(
  viewer: User,
  input: Record<string, unknown>,
  requestId: string,
): Promise<PublicPushSubscription> {
  if (!getPushPublicConfiguration().configured) {
    throw new ApiError(
      503,
      "WEB_PUSH_NOT_CONFIGURED",
      "Web Push is not configured for this deployment.",
    );
  }
  const subscription = parseSubscription(input);
  const endpointHash = await sha256Hex(subscription.endpoint);
  const subscriptionId = `push_${endpointHash.slice(0, 40)}`;
  const now = new Date().toISOString();
  const db = getD1Binding();

  const [existing, countRow] = await Promise.all([
    db
      .prepare(
        `SELECT tenant_id AS tenantId, user_id AS userId
         FROM push_subscriptions
         WHERE endpoint_hash = ?
         LIMIT 1`,
      )
      .bind(endpointHash)
      .first<{ tenantId: string; userId: string }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS subscriptionCount
         FROM push_subscriptions
         WHERE tenant_id = ?
           AND user_id = ?
           AND endpoint_hash <> ?
           AND (expiration_time_ms IS NULL OR expiration_time_ms > ?)`,
      )
      .bind(viewer.tenantId, viewer.id, endpointHash, Date.now())
      .first<{ subscriptionCount: number }>(),
  ]);

  const alreadyOwned =
    existing?.tenantId === viewer.tenantId && existing.userId === viewer.id;
  if (existing && !alreadyOwned) {
    throw new ApiError(
      409,
      "PUSH_SUBSCRIPTION_ALREADY_REGISTERED",
      "The push subscription is already registered.",
    );
  }
  if (
    !alreadyOwned &&
    Number(countRow?.subscriptionCount ?? 0) >= MAX_PUSH_SUBSCRIPTIONS_PER_USER
  ) {
    throw new ApiError(
      409,
      "PUSH_SUBSCRIPTION_LIMIT",
      `A user can register at most ${MAX_PUSH_SUBSCRIPTIONS_PER_USER} devices.`,
    );
  }

  await db.batch([
    db
      .prepare(
        `INSERT INTO push_subscriptions (
           id, tenant_id, user_id, endpoint, endpoint_hash, p256dh_key,
           auth_key, expiration_time_ms, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint_hash) DO UPDATE SET
            endpoint = excluded.endpoint,
            p256dh_key = excluded.p256dh_key,
            auth_key = excluded.auth_key,
            expiration_time_ms = excluded.expiration_time_ms,
            updated_at = excluded.updated_at
          WHERE push_subscriptions.tenant_id = excluded.tenant_id
            AND push_subscriptions.user_id = excluded.user_id`,
      )
      .bind(
        subscriptionId,
        viewer.tenantId,
        viewer.id,
        subscription.endpoint,
        endpointHash,
        subscription.keys.p256dh,
        subscription.keys.auth,
        subscription.expirationTime,
        now,
        now,
      ),
    auditStatement({
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "notification.push_subscription.registered",
      entityType: "push_subscription",
      entityId: subscriptionId,
      requestId,
      occurredAt: now,
    }),
  ]);

  const stored = await loadPublicPushSubscription(viewer, subscriptionId);
  if (!stored) {
    throw new Error("Registered push subscription could not be loaded.");
  }
  return stored;
}

export async function unregisterPushSubscription(
  viewer: User,
  input: Record<string, unknown>,
  requestId: string,
): Promise<boolean> {
  assertOnlyFields(input, ["endpoint"]);
  let endpoint: string;
  try {
    endpoint = normalizePushEndpoint(input.endpoint);
  } catch (error) {
    throw invalidSubscriptionError(error);
  }
  const endpointHash = await sha256Hex(endpoint);
  const db = getD1Binding();
  const existing = await db
    .prepare(
      `SELECT id
       FROM push_subscriptions
       WHERE tenant_id = ? AND user_id = ? AND endpoint_hash = ?
       LIMIT 1`,
    )
    .bind(viewer.tenantId, viewer.id, endpointHash)
    .first<{ id: string }>();
  if (!existing) return false;

  const now = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        `DELETE FROM push_subscriptions
         WHERE tenant_id = ? AND user_id = ? AND endpoint_hash = ?`,
      )
      .bind(viewer.tenantId, viewer.id, endpointHash),
    auditStatement({
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "notification.push_subscription.removed",
      entityType: "push_subscription",
      entityId: existing.id,
      requestId,
      occurredAt: now,
    }),
  ]);
  return true;
}

export async function loadNotificationPreferences(
  viewer: User,
): Promise<NotificationPreferences> {
  const row = await getD1Binding()
    .prepare(
      `SELECT
         push_enabled AS pushEnabled,
         message_notifications AS messageNotifications,
         call_notifications AS callNotifications,
         show_previews AS showPreviews,
         sound_enabled AS soundEnabled,
         updated_at AS updatedAt
       FROM notification_preferences
       WHERE tenant_id = ? AND user_id = ?
       LIMIT 1`,
    )
    .bind(viewer.tenantId, viewer.id)
    .first<GlobalPreferenceRow>();
  return row ? toNotificationPreferences(row) : defaultNotificationPreferences();
}

export async function updateNotificationPreferences(
  viewer: User,
  input: Record<string, unknown>,
  requestId: string,
): Promise<NotificationPreferences> {
  assertOnlyFields(input, GLOBAL_PREFERENCE_FIELDS);
  const changedFields = GLOBAL_PREFERENCE_FIELDS.filter((field) => field in input);
  if (changedFields.length === 0) {
    throw new ApiError(
      400,
      "NOTIFICATION_PREFERENCES_PATCH_EMPTY",
      "At least one notification preference is required.",
    );
  }
  const current = await loadNotificationPreferences(viewer);
  const next: NotificationPreferences = { ...current };
  for (const field of changedFields) {
    next[field] = parseBoolean(input[field], field);
  }
  const now = new Date().toISOString();
  const db = getD1Binding();
  await db.batch([
    db
      .prepare(
        `INSERT INTO notification_preferences (
           tenant_id, user_id, push_enabled, message_notifications,
           call_notifications, show_previews, sound_enabled, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, user_id) DO UPDATE SET
           push_enabled = excluded.push_enabled,
           message_notifications = excluded.message_notifications,
           call_notifications = excluded.call_notifications,
           show_previews = excluded.show_previews,
           sound_enabled = excluded.sound_enabled,
           updated_at = excluded.updated_at`,
      )
      .bind(
        viewer.tenantId,
        viewer.id,
        booleanInt(next.pushEnabled),
        booleanInt(next.messageNotifications),
        booleanInt(next.callNotifications),
        booleanInt(next.showPreviews),
        booleanInt(next.soundEnabled),
        now,
      ),
    auditStatement({
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "notification.preferences.updated",
      entityType: "user",
      entityId: viewer.id,
      requestId,
      occurredAt: now,
      metadata: { changedFields },
    }),
  ]);
  return { ...next, updatedAt: now };
}

export async function loadConversationNotificationPreferences(
  viewer: User,
  conversationId: string,
): Promise<ConversationNotificationPreferences> {
  await requireConversationAccess(viewer, conversationId, "read");
  const row = await getD1Binding()
    .prepare(
      `SELECT
         mode,
         call_notifications AS callNotifications,
         muted_until AS mutedUntil,
         updated_at AS updatedAt
       FROM conversation_notification_preferences
       WHERE tenant_id = ? AND conversation_id = ? AND user_id = ?
       LIMIT 1`,
    )
    .bind(viewer.tenantId, conversationId, viewer.id)
    .first<ConversationPreferenceRow>();
  return normalizeConversationPreferences(
    row
      ? {
          conversationId,
          mode: row.mode,
          callNotifications: numberBoolean(row.callNotifications),
          mutedUntil: row.mutedUntil,
          updatedAt: row.updatedAt,
        }
      : defaultConversationPreferences(conversationId),
  );
}

export async function updateConversationNotificationPreferences(
  viewer: User,
  conversationId: string,
  input: Record<string, unknown>,
  requestId: string,
): Promise<ConversationNotificationPreferences> {
  assertOnlyFields(input, CONVERSATION_PREFERENCE_FIELDS);
  const changedFields = CONVERSATION_PREFERENCE_FIELDS.filter(
    (field) => field in input,
  );
  if (changedFields.length === 0) {
    throw new ApiError(
      400,
      "CONVERSATION_NOTIFICATION_PATCH_EMPTY",
      "At least one conversation notification preference is required.",
    );
  }
  const current = await loadConversationNotificationPreferences(
    viewer,
    conversationId,
  );
  const mode =
    "mode" in input ? parseConversationMode(input.mode) : current.mode;
  const callNotifications =
    "callNotifications" in input
      ? parseBoolean(input.callNotifications, "callNotifications")
      : current.callNotifications;
  let mutedUntil =
    "mutedUntil" in input
      ? parseMutedUntil(input.mutedUntil)
      : current.mutedUntil;
  if (mode !== "muted") {
    if ("mutedUntil" in input && mutedUntil !== null) {
      throw new ApiError(
        400,
        "MUTED_UNTIL_REQUIRES_MUTED_MODE",
        "mutedUntil can only be set when mode is muted.",
      );
    }
    mutedUntil = null;
  }

  const now = new Date().toISOString();
  const db = getD1Binding();
  await db.batch([
    db
      .prepare(
        `INSERT INTO conversation_notification_preferences (
           tenant_id, conversation_id, user_id, mode, call_notifications,
           muted_until, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id, user_id) DO UPDATE SET
           tenant_id = excluded.tenant_id,
           mode = excluded.mode,
           call_notifications = excluded.call_notifications,
           muted_until = excluded.muted_until,
           updated_at = excluded.updated_at`,
      )
      .bind(
        viewer.tenantId,
        conversationId,
        viewer.id,
        mode,
        booleanInt(callNotifications),
        mutedUntil,
        now,
      ),
    auditStatement({
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "notification.conversation_preferences.updated",
      entityType: "conversation_notification_preferences",
      entityId: `${conversationId}:${viewer.id}`,
      conversationId,
      requestId,
      occurredAt: now,
      metadata: { changedFields },
    }),
  ]);
  return {
    conversationId,
    mode,
    callNotifications,
    mutedUntil,
    updatedAt: now,
  };
}

export async function resetConversationNotificationPreferences(
  viewer: User,
  conversationId: string,
  requestId: string,
): Promise<ConversationNotificationPreferences> {
  await requireConversationAccess(viewer, conversationId, "read");
  const now = new Date().toISOString();
  const db = getD1Binding();
  await db.batch([
    db
      .prepare(
        `DELETE FROM conversation_notification_preferences
         WHERE tenant_id = ? AND conversation_id = ? AND user_id = ?`,
      )
      .bind(viewer.tenantId, conversationId, viewer.id),
    auditStatement({
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "notification.conversation_preferences.reset",
      entityType: "conversation_notification_preferences",
      entityId: `${conversationId}:${viewer.id}`,
      conversationId,
      requestId,
      occurredAt: now,
    }),
  ]);
  return defaultConversationPreferences(conversationId);
}

export async function loadPushDeliveryTargets(
  user: Pick<User, "tenantId" | "id">,
): Promise<PushDeliveryTarget[]> {
  const result = await getD1Binding()
    .prepare(
      `SELECT
         id,
         tenant_id AS tenantId,
         user_id AS userId,
         endpoint,
         p256dh_key AS p256dh,
         auth_key AS auth,
         expiration_time_ms AS expirationTime
       FROM push_subscriptions
       WHERE tenant_id = ?
         AND user_id = ?
         AND (expiration_time_ms IS NULL OR expiration_time_ms > ?)
       ORDER BY updated_at DESC, id`,
    )
    .bind(user.tenantId, user.id, Date.now())
    .all<{
      id: string;
      tenantId: string;
      userId: string;
      endpoint: string;
      p256dh: string;
      auth: string;
      expirationTime: number | null;
    }>();

  return result.results.map((row) => ({
    id: row.id,
    tenantId: row.tenantId,
    userId: row.userId,
    subscription: {
      endpoint: row.endpoint,
      expirationTime:
        row.expirationTime === null ? null : Number(row.expirationTime),
      keys: { p256dh: row.p256dh, auth: row.auth },
    },
  }));
}

export async function removeExpiredPushDeliveryTarget(
  target: Pick<PushDeliveryTarget, "id" | "tenantId" | "userId">,
): Promise<void> {
  await getD1Binding()
    .prepare(
      `DELETE FROM push_subscriptions
       WHERE id = ? AND tenant_id = ? AND user_id = ?`,
    )
    .bind(target.id, target.tenantId, target.userId)
    .run();
}

type GlobalPreferenceRow = {
  pushEnabled: number;
  messageNotifications: number;
  callNotifications: number;
  showPreviews: number;
  soundEnabled: number;
  updatedAt: string;
};

type ConversationPreferenceRow = {
  mode: "all" | "mentions" | "muted";
  callNotifications: number;
  mutedUntil: string | null;
  updatedAt: string;
};

function parseSubscription(
  input: Record<string, unknown>,
): NormalizedWebPushSubscription {
  try {
    return normalizeWebPushSubscription(input);
  } catch (error) {
    throw invalidSubscriptionError(error);
  }
}

function invalidSubscriptionError(error: unknown): ApiError {
  if (error instanceof WebPushValidationError) {
    return new ApiError(
      400,
      "INVALID_PUSH_SUBSCRIPTION",
      "The push subscription is invalid.",
    );
  }
  throw error;
}

async function loadPublicPushSubscription(
  viewer: User,
  subscriptionId: string,
): Promise<PublicPushSubscription | null> {
  const row = await getD1Binding()
    .prepare(
      `SELECT
         id,
         expiration_time_ms AS expirationTime,
         created_at AS createdAt,
         updated_at AS updatedAt
       FROM push_subscriptions
       WHERE id = ? AND tenant_id = ? AND user_id = ?
       LIMIT 1`,
    )
    .bind(subscriptionId, viewer.tenantId, viewer.id)
    .first<{
      id: string;
      expirationTime: number | null;
      createdAt: string;
      updatedAt: string;
    }>();
  if (!row) return null;
  return {
    id: row.id,
    expirationTime:
      row.expirationTime === null ? null : Number(row.expirationTime),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function defaultNotificationPreferences(): NotificationPreferences {
  return {
    pushEnabled: true,
    messageNotifications: true,
    callNotifications: true,
    showPreviews: false,
    soundEnabled: true,
    updatedAt: null,
  };
}

function toNotificationPreferences(
  row: GlobalPreferenceRow,
): NotificationPreferences {
  return {
    pushEnabled: numberBoolean(row.pushEnabled),
    messageNotifications: numberBoolean(row.messageNotifications),
    callNotifications: numberBoolean(row.callNotifications),
    showPreviews: numberBoolean(row.showPreviews),
    soundEnabled: numberBoolean(row.soundEnabled),
    updatedAt: row.updatedAt,
  };
}

function defaultConversationPreferences(
  conversationId: string,
): ConversationNotificationPreferences {
  return {
    conversationId,
    mode: "all",
    callNotifications: true,
    mutedUntil: null,
    updatedAt: null,
  };
}

function normalizeConversationPreferences(
  preferences: ConversationNotificationPreferences,
): ConversationNotificationPreferences {
  if (
    preferences.mode === "muted" &&
    preferences.mutedUntil &&
    Date.parse(preferences.mutedUntil) <= Date.now()
  ) {
    return { ...preferences, mode: "all", mutedUntil: null };
  }
  return preferences;
}

function parseConversationMode(
  value: unknown,
): ConversationNotificationPreferences["mode"] {
  if (value !== "all" && value !== "mentions" && value !== "muted") {
    throw new ApiError(
      400,
      "INVALID_NOTIFICATION_MODE",
      "mode must be all, mentions or muted.",
    );
  }
  return value;
}

function parseMutedUntil(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new ApiError(
      400,
      "INVALID_MUTED_UNTIL",
      "mutedUntil must be an ISO date or null.",
    );
  }
  const timestamp = Date.parse(value);
  const minimum = Date.now() + 60 * 1000;
  const maximum = Date.now() + MAX_MUTE_DURATION_MS;
  if (!Number.isFinite(timestamp) || timestamp < minimum || timestamp > maximum) {
    throw new ApiError(
      400,
      "INVALID_MUTED_UNTIL",
      "mutedUntil must be between one minute and one year from now.",
    );
  }
  return new Date(timestamp).toISOString();
}

function parseBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new ApiError(400, "INVALID_FIELD", `${field} must be a boolean.`);
  }
  return value;
}

function assertOnlyFields(
  input: Record<string, unknown>,
  allowed: readonly string[],
): void {
  const unsupported = Object.keys(input).find((key) => !allowed.includes(key));
  if (unsupported) {
    throw new ApiError(
      400,
      "UNSUPPORTED_NOTIFICATION_FIELD",
      "The notification request contains an unsupported field.",
    );
  }
}

function booleanInt(value: boolean): number {
  return value ? 1 : 0;
}

function numberBoolean(value: number): boolean {
  return Number(value) !== 0;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function auditStatement(input: {
  tenantId: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  requestId: string;
  occurredAt: string;
  conversationId?: string;
  metadata?: Record<string, unknown>;
}): D1PreparedStatement {
  return getD1Binding()
    .prepare(
      `INSERT INTO audit_log (
         id, tenant_id, actor_id, action, entity_type, entity_id,
         conversation_id, metadata_json, occurred_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      `audit_${crypto.randomUUID()}`,
      input.tenantId,
      input.actorId,
      input.action,
      input.entityType,
      input.entityId,
      input.conversationId ?? null,
      JSON.stringify({ requestId: input.requestId, ...(input.metadata ?? {}) }),
      input.occurredAt,
    );
}
