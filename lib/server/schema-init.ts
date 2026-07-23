import { getD1Binding } from "@/db";

const schemaStatements = [
  `CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY NOT NULL,
    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS tenants_slug_uidx ON tenants (slug)`,
  `CREATE INDEX IF NOT EXISTS tenants_status_idx ON tenants (status)`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    email TEXT NOT NULL,
    display_name TEXT NOT NULL,
    avatar_url TEXT,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','manager','member','auditor','guest')),
    account_type TEXT NOT NULL DEFAULT 'internal' CHECK (account_type IN ('internal','customer')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','invited','disabled')),
    last_seen_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS users_email_uidx ON users (email)`,
  `CREATE INDEX IF NOT EXISTS users_tenant_idx ON users (tenant_id)`,
  `CREATE INDEX IF NOT EXISTS users_tenant_status_idx ON users (tenant_id, status)`,
  `CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('direct','group','channel','customer')),
    title TEXT NOT NULL,
    avatar_url TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived','locked')),
    security_level TEXT NOT NULL DEFAULT 'standard' CHECK (security_level IN ('standard','confidential','restricted')),
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    crm_entity_type TEXT,
    crm_entity_id TEXT,
    last_message_at TEXT,
    last_message_preview TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS conversations_tenant_last_message_idx ON conversations (tenant_id, last_message_at)`,
  `CREATE INDEX IF NOT EXISTS conversations_crm_idx ON conversations (tenant_id, crm_entity_type, crm_entity_id)`,
  `CREATE TABLE IF NOT EXISTS members (
    tenant_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member','guest')),
    can_post INTEGER NOT NULL DEFAULT 1 CHECK (can_post IN (0,1)),
    joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT members_pk PRIMARY KEY (conversation_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS members_tenant_user_idx ON members (tenant_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS members_conversation_idx ON members (conversation_id)`,
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','system','file','voice')),
    body TEXT NOT NULL,
    reply_to_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
    client_nonce TEXT,
    status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible','edited','deleted','redacted')),
    edited_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS messages_tenant_conversation_created_idx ON messages (tenant_id, conversation_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS messages_reply_idx ON messages (reply_to_id)`,
  `CREATE INDEX IF NOT EXISTS messages_tenant_conversation_sender_status_idx ON messages (tenant_id, conversation_id, sender_id, status)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS messages_client_nonce_uidx ON messages (conversation_id, sender_id, client_nonce)`,
  `CREATE TABLE IF NOT EXISTS receipts (
    tenant_id TEXT NOT NULL,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delivered_at TEXT,
    read_at TEXT,
    CONSTRAINT receipts_pk PRIMARY KEY (message_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS receipts_tenant_user_read_idx ON receipts (tenant_id, user_id, read_at)`,
  `CREATE TABLE IF NOT EXISTS message_reactions (
    tenant_id TEXT NOT NULL,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL CHECK (length(emoji) BETWEEN 1 AND 16),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT message_reactions_pk PRIMARY KEY (message_id, user_id, emoji)
  )`,
  `CREATE INDEX IF NOT EXISTS message_reactions_tenant_message_idx ON message_reactions (tenant_id, message_id)`,
  `CREATE INDEX IF NOT EXISTS message_reactions_tenant_user_idx ON message_reactions (tenant_id, user_id)`,
  `CREATE TABLE IF NOT EXISTS operation_requests (
    tenant_id TEXT NOT NULL,
    actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL CHECK (length(scope) BETWEEN 1 AND 160),
    client_nonce TEXT NOT NULL CHECK (length(client_nonce) BETWEEN 8 AND 100),
    request_hash TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    outbox_event_id TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    expires_at TEXT NOT NULL,
    CONSTRAINT operation_requests_pk PRIMARY KEY (tenant_id, actor_id, scope, client_nonce)
  )`,
  `CREATE INDEX IF NOT EXISTS operation_requests_expiry_idx ON operation_requests (tenant_id, expires_at)`,
  `CREATE TABLE IF NOT EXISTS audit_log (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS audit_log_tenant_occurred_idx ON audit_log (tenant_id, occurred_at)`,
  `CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON audit_log (tenant_id, entity_type, entity_id)`,
  `CREATE TABLE IF NOT EXISTS crm_outbox (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','processed','failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    available_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    locked_at TEXT,
    processed_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS crm_outbox_dispatch_idx ON crm_outbox (status, available_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS crm_outbox_tenant_aggregate_idx ON crm_outbox (tenant_id, aggregate_type, aggregate_id)`,
] as const;

let initialization: Promise<void> | null = null;

/**
 * Makes the demo self-bootstrapping in local and preview D1 environments.
 * Every prepare receives exactly one SQL statement; D1 runs them as a batch.
 */
export async function ensureD1Schema(): Promise<void> {
  if (!initialization) {
    initialization = initialize().catch((error) => {
      initialization = null;
      throw error;
    });
  }

  await initialization;
}

async function initialize(): Promise<void> {
  const d1 = getD1Binding();
  await d1.batch(schemaStatements.map((statement) => d1.prepare(statement)));
}
