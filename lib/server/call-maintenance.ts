const LAZY_CLEANUP_INTERVAL_MS = 60_000;
const EVENT_DELETE_BATCH_SIZE = 5_000;

let nextLazyCleanupAt = 0;
let lazyCleanupInFlight: Promise<void> | null = null;

type CleanupOptions = {
  tenantId?: string;
  deleteExpiredEvents?: boolean;
};

/**
 * Expires call leases in a D1 transaction. Tenant-scoped cleanup is used on
 * request paths; the scheduled Worker handler performs the indexed global pass.
 */
export async function cleanupExpiredCallState(
  d1: D1Database,
  options: CleanupOptions = {},
): Promise<void> {
  const now = new Date().toISOString();
  const tenantId = options.tenantId;
  const callPredicate = tenantId
    ? "tenant_id = ? AND active_key = 'active' AND expires_at <= ?"
    : "active_key = 'active' AND expires_at <= ?";
  const callBindings = tenantId ? [tenantId, now] : [now];
  const auditBindings = [now, ...callBindings];
  const participantPredicate = tenantId
    ? `tenant_id = ? AND active_key = 'active'
       AND call_id IN (
         SELECT id FROM calls
         WHERE tenant_id = ? AND active_key = 'active' AND expires_at <= ?
       )`
    : `active_key = 'active'
       AND call_id IN (
         SELECT id FROM calls
         WHERE active_key = 'active' AND expires_at <= ?
       )`;
  const participantBindings = tenantId
    ? [tenantId, tenantId, now]
    : [now];

  const statements = [
    d1
      .prepare(
        `INSERT INTO audit_log (
           id, tenant_id, actor_id, action, entity_type, entity_id,
           conversation_id, metadata_json, occurred_at
         )
         SELECT
           'audit_call_expire_' || lower(hex(randomblob(16))),
           tenant_id,
           NULL,
           'call.expire',
           'call',
           id,
           conversation_id,
           '{"reason":"ttl"}',
           ?
         FROM calls
         WHERE ${callPredicate}`,
      )
      .bind(...auditBindings),
    d1
      .prepare(
        `UPDATE call_participants
         SET state = 'left',
             active_key = NULL,
             left_at = COALESCE(left_at, ?),
             updated_at = ?
         WHERE ${participantPredicate}`,
      )
      .bind(now, now, ...participantBindings),
    d1
      .prepare(
        `UPDATE calls
         SET status = 'expired',
             active_key = NULL,
             ended_at = COALESCE(ended_at, ?),
             updated_at = ?
         WHERE ${callPredicate}`,
      )
      .bind(now, now, ...callBindings),
  ];

  if (options.deleteExpiredEvents) {
    const eventPredicate = tenantId
      ? "tenant_id = ? AND expires_at <= ?"
      : "expires_at <= ?";
    const eventBindings = tenantId ? [tenantId, now] : [now];
    statements.push(
      d1
        .prepare(
          `DELETE FROM call_events
           WHERE id IN (
             SELECT id
             FROM call_events
             WHERE ${eventPredicate}
             ORDER BY expires_at
             LIMIT ${EVENT_DELETE_BATCH_SIZE}
           )`,
        )
        .bind(...eventBindings),
    );
  }

  await d1.batch(statements);
}

/**
 * Polling endpoints can run every few seconds. This gate keeps maintenance to
 * at most one indexed D1 batch per isolate per minute.
 */
export async function maybeCleanupExpiredCallState(
  d1: D1Database,
  tenantId: string,
): Promise<void> {
  if (lazyCleanupInFlight) {
    await lazyCleanupInFlight;
    return;
  }
  if (Date.now() < nextLazyCleanupAt) return;

  nextLazyCleanupAt = Date.now() + LAZY_CLEANUP_INTERVAL_MS;
  lazyCleanupInFlight = cleanupExpiredCallState(d1, {
    tenantId,
    deleteExpiredEvents: true,
  });
  try {
    await lazyCleanupInFlight;
  } catch (error) {
    nextLazyCleanupAt = 0;
    throw error;
  } finally {
    lazyCleanupInFlight = null;
  }
}
