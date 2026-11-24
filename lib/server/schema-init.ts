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
    avatar_object_key TEXT,
    job_title TEXT,
    bio TEXT,
    presence_state TEXT NOT NULL DEFAULT 'available' CHECK (presence_state IN ('available','focus','away','dnd')),
    status_emoji TEXT,
    status_text TEXT,
    status_expires_at TEXT,
    accent_color TEXT NOT NULL DEFAULT 'sapphire' CHECK (accent_color IN ('sapphire','emerald','amethyst','coral','champagne')),
    profile_badge TEXT NOT NULL DEFAULT 'none' CHECK (profile_badge IN ('none','expert','leader','creator','trusted')),
    chat_density TEXT NOT NULL DEFAULT 'comfortable' CHECK (chat_density IN ('comfortable','compact')),
    chat_wallpaper TEXT NOT NULL DEFAULT 'midnight' CHECK (chat_wallpaper IN ('midnight','graphite','aurora','plain')),
    motion_enabled INTEGER NOT NULL DEFAULT 1 CHECK (motion_enabled IN (0,1)),
    enter_to_send INTEGER NOT NULL DEFAULT 1 CHECK (enter_to_send IN (0,1)),
    show_message_preview INTEGER NOT NULL DEFAULT 1 CHECK (show_message_preview IN (0,1)),
    call_noise_suppression INTEGER NOT NULL DEFAULT 1 CHECK (call_noise_suppression IN (0,1)),
    call_auto_gain INTEGER NOT NULL DEFAULT 1 CHECK (call_auto_gain IN (0,1)),
    call_hd_video INTEGER NOT NULL DEFAULT 1 CHECK (call_hd_video IN (0,1)),
    call_mirror_video INTEGER NOT NULL DEFAULT 1 CHECK (call_mirror_video IN (0,1)),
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
  `CREATE TABLE IF NOT EXISTS contacts (
    tenant_id TEXT NOT NULL,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    contact_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT contacts_pk PRIMARY KEY (owner_user_id, contact_user_id),
    CONSTRAINT contacts_not_self_check CHECK (owner_user_id <> contact_user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS contacts_tenant_owner_idx ON contacts (tenant_id, owner_user_id)`,
  `CREATE INDEX IF NOT EXISTS contacts_tenant_contact_idx ON contacts (tenant_id, contact_user_id)`,
  `CREATE TABLE IF NOT EXISTS auth_accounts (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL CHECK (provider IN ('local','github','google')),
    provider_subject TEXT NOT NULL,
    password_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_login_at TEXT,
    CONSTRAINT auth_accounts_password_check CHECK (
      (provider = 'local' AND password_hash IS NOT NULL) OR
      (provider != 'local' AND password_hash IS NULL)
    )
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS auth_accounts_provider_subject_uidx ON auth_accounts (provider, provider_subject)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS auth_accounts_user_provider_uidx ON auth_accounts (user_id, provider)`,
  `CREATE INDEX IF NOT EXISTS auth_accounts_user_idx ON auth_accounts (user_id)`,
  `CREATE TABLE IF NOT EXISTS email_verifications (
    challenge_hash TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES auth_accounts(id) ON DELETE CASCADE,
    password_hash TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    consumed_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS email_verifications_user_uidx ON email_verifications (user_id)`,
  `CREATE INDEX IF NOT EXISTS email_verifications_expiry_idx ON email_verifications (expires_at)`,
  `CREATE TABLE IF NOT EXISTS auth_sessions (
    session_hash TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_agent_hash TEXT,
    ip_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    expires_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions (user_id)`,
  `CREATE INDEX IF NOT EXISTS auth_sessions_expiry_idx ON auth_sessions (expires_at)`,
  `CREATE TABLE IF NOT EXISTS oauth_flows (
    state_hash TEXT PRIMARY KEY NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('github','google')),
    verifier_ciphertext TEXT NOT NULL,
    return_to TEXT NOT NULL DEFAULT '/',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    expires_at TEXT NOT NULL,
    used_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS oauth_flows_expiry_idx ON oauth_flows (expires_at)`,
  `CREATE TABLE IF NOT EXISTS auth_rate_limits (
    bucket_hash TEXT NOT NULL,
    window_start INTEGER NOT NULL,
    request_count INTEGER NOT NULL DEFAULT 1 CHECK (request_count > 0),
    expires_at TEXT NOT NULL,
    CONSTRAINT auth_rate_limits_pk PRIMARY KEY (bucket_hash, window_start)
  )`,
  `CREATE INDEX IF NOT EXISTS auth_rate_limits_expiry_idx ON auth_rate_limits (expires_at)`,
  `CREATE TABLE IF NOT EXISTS auth_requests (
    scope TEXT NOT NULL,
    nonce_hash TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    result_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    expires_at TEXT NOT NULL,
    CONSTRAINT auth_requests_pk PRIMARY KEY (scope, nonce_hash)
  )`,
  `CREATE INDEX IF NOT EXISTS auth_requests_expiry_idx ON auth_requests (expires_at)`,
  `CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('direct','group','channel','customer')),
    room_type TEXT NOT NULL DEFAULT 'chat' CHECK (room_type IN ('chat','meeting')),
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
  `CREATE TABLE IF NOT EXISTS user_conversation_pins (
    tenant_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 7),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT user_conversation_pins_pk PRIMARY KEY (user_id, conversation_id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS user_conversation_pins_user_position_uidx ON user_conversation_pins (tenant_id, user_id, position)`,
  `CREATE INDEX IF NOT EXISTS user_conversation_pins_tenant_user_idx ON user_conversation_pins (tenant_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS user_conversation_pins_conversation_idx ON user_conversation_pins (conversation_id)`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL CHECK (length(endpoint) BETWEEN 12 AND 2048),
    endpoint_hash TEXT NOT NULL CHECK (length(endpoint_hash) = 64),
    p256dh_key TEXT NOT NULL CHECK (length(p256dh_key) = 87),
    auth_key TEXT NOT NULL CHECK (length(auth_key) = 22),
    expiration_time_ms INTEGER,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS push_subscriptions_endpoint_hash_uidx ON push_subscriptions (endpoint_hash)`,
  `CREATE INDEX IF NOT EXISTS push_subscriptions_tenant_user_updated_idx ON push_subscriptions (tenant_id, user_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS push_subscriptions_expiration_idx ON push_subscriptions (expiration_time_ms)`,
  `CREATE TABLE IF NOT EXISTS notification_preferences (
    tenant_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    push_enabled INTEGER NOT NULL DEFAULT 1 CHECK (push_enabled IN (0,1)),
    message_notifications INTEGER NOT NULL DEFAULT 1 CHECK (message_notifications IN (0,1)),
    call_notifications INTEGER NOT NULL DEFAULT 1 CHECK (call_notifications IN (0,1)),
    show_previews INTEGER NOT NULL DEFAULT 0 CHECK (show_previews IN (0,1)),
    sound_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sound_enabled IN (0,1)),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT notification_preferences_pk PRIMARY KEY (tenant_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS notification_preferences_user_idx ON notification_preferences (user_id)`,
  `CREATE TABLE IF NOT EXISTS conversation_notification_preferences (
    tenant_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mode TEXT NOT NULL DEFAULT 'all' CHECK (mode IN ('all','mentions','muted')),
    call_notifications INTEGER NOT NULL DEFAULT 1 CHECK (call_notifications IN (0,1)),
    muted_until TEXT,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT conversation_notification_preferences_pk PRIMARY KEY (conversation_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS conversation_notification_preferences_tenant_user_idx ON conversation_notification_preferences (tenant_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS conversation_notification_preferences_conversation_idx ON conversation_notification_preferences (conversation_id)`,
  `CREATE TABLE IF NOT EXISTS invitations (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    display_name TEXT,
    tenant_role TEXT NOT NULL DEFAULT 'member' CHECK (tenant_role IN ('admin','manager','member','auditor','guest')),
    member_role TEXT NOT NULL DEFAULT 'member' CHECK (member_role IN ('admin','member','guest')),
    account_type TEXT NOT NULL DEFAULT 'internal' CHECK (account_type IN ('internal','customer')),
    token_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
    invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    accepted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    expires_at TEXT NOT NULL,
    accepted_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS invitations_token_hash_uidx ON invitations (token_hash)`,
  `CREATE INDEX IF NOT EXISTS invitations_tenant_status_created_idx ON invitations (tenant_id, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS invitations_tenant_email_idx ON invitations (tenant_id, email)`,
  `CREATE INDEX IF NOT EXISTS invitations_conversation_idx ON invitations (conversation_id)`,
  `CREATE TABLE IF NOT EXISTS media_objects (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    object_key TEXT NOT NULL,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size > 0),
    purpose TEXT NOT NULL DEFAULT 'attachment' CHECK (purpose IN ('voice','video-message','attachment')),
    duration_ms INTEGER,
    status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','deleted')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    deleted_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS media_objects_object_key_uidx ON media_objects (object_key)`,
  `CREATE INDEX IF NOT EXISTS media_objects_tenant_conversation_idx ON media_objects (tenant_id, conversation_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS media_objects_uploader_idx ON media_objects (tenant_id, uploader_id)`,
  `CREATE TABLE IF NOT EXISTS calls (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    mode TEXT NOT NULL CHECK (mode IN ('audio','video')),
    status TEXT NOT NULL DEFAULT 'ringing' CHECK (status IN ('ringing','active','ended','expired')),
    active_key TEXT DEFAULT 'active',
    client_nonce TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    joined_at TEXT,
    ended_at TEXT,
    expires_at TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT calls_active_key_check CHECK (
      (status IN ('ringing','active') AND active_key = 'active') OR
      (status IN ('ended','expired') AND active_key IS NULL)
    )
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS calls_conversation_active_uidx ON calls (tenant_id, conversation_id, active_key)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS calls_creator_nonce_uidx ON calls (tenant_id, created_by, client_nonce)`,
  `CREATE INDEX IF NOT EXISTS calls_tenant_status_expiry_idx ON calls (tenant_id, status, expires_at)`,
  `CREATE INDEX IF NOT EXISTS calls_active_expiry_idx ON calls (active_key, expires_at)`,
  `CREATE INDEX IF NOT EXISTS calls_tenant_active_expiry_idx ON calls (tenant_id, active_key, expires_at)`,
  `CREATE TABLE IF NOT EXISTS call_participants (
    tenant_id TEXT NOT NULL,
    call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    state TEXT NOT NULL CHECK (state IN ('invited','joined','left')),
    active_key TEXT DEFAULT 'active',
    joined_at TEXT,
    left_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT call_participants_pk PRIMARY KEY (call_id, user_id),
    CONSTRAINT call_participants_active_key_check CHECK (
      (state IN ('invited','joined') AND active_key = 'active') OR
      (state = 'left' AND active_key IS NULL)
    )
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS call_participants_user_active_uidx ON call_participants (tenant_id, user_id, active_key)`,
  `CREATE INDEX IF NOT EXISTS call_participants_call_idx ON call_participants (tenant_id, call_id)`,
  `CREATE TABLE IF NOT EXISTS call_events (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
    from_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    to_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (event_type IN ('call.started','participant.joined','call.ended','signal.offer','signal.answer','signal.ice')),
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    expires_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS call_events_tenant_call_cursor_idx ON call_events (tenant_id, call_id, created_at, id)`,
  `CREATE INDEX IF NOT EXISTS call_events_expiry_idx ON call_events (expires_at)`,
  `CREATE INDEX IF NOT EXISTS call_events_tenant_expiry_idx ON call_events (tenant_id, expires_at)`,
  `CREATE INDEX IF NOT EXISTS call_events_recipient_idx ON call_events (tenant_id, to_user_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','system','file','voice','video')),
    body TEXT NOT NULL,
    reply_to_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
    forwarded_from_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
    media_id TEXT REFERENCES media_objects(id) ON DELETE SET NULL,
    client_nonce TEXT,
    status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible','edited','deleted','redacted')),
    edited_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS messages_tenant_conversation_created_idx ON messages (tenant_id, conversation_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS messages_reply_idx ON messages (reply_to_id)`,
  `CREATE INDEX IF NOT EXISTS messages_forwarded_from_idx ON messages (forwarded_from_id)`,
  `CREATE INDEX IF NOT EXISTS messages_media_idx ON messages (media_id)`,
  `CREATE INDEX IF NOT EXISTS messages_tenant_conversation_sender_status_idx ON messages (tenant_id, conversation_id, sender_id, status)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS messages_client_nonce_uidx ON messages (conversation_id, sender_id, client_nonce)`,
  `CREATE TABLE IF NOT EXISTS conversation_pins (
    tenant_id TEXT NOT NULL,
    conversation_id TEXT PRIMARY KEY NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    pinned_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    pinned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS conversation_pins_tenant_idx ON conversation_pins (tenant_id, conversation_id)`,
  `CREATE INDEX IF NOT EXISTS conversation_pins_message_idx ON conversation_pins (tenant_id, message_id)`,
  `CREATE INDEX IF NOT EXISTS conversation_pins_actor_idx ON conversation_pins (tenant_id, pinned_by)`,
  `CREATE TABLE IF NOT EXISTS receipts (
    tenant_id TEXT NOT NULL,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delivered_at TEXT,
    read_at TEXT,
    CONSTRAINT receipts_pk PRIMARY KEY (message_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS receipts_tenant_user_read_idx ON receipts (tenant_id, user_id, read_at)`,
  `CREATE TABLE IF NOT EXISTS notification_outbox (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    recipient_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    event_kind TEXT NOT NULL CHECK (event_kind IN ('message','call')),
    entity_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','processed','failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
    available_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    locked_at TEXT,
    lock_token TEXT,
    processed_at TEXT,
    last_error_code TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT notification_outbox_actor_recipient_check CHECK (actor_user_id IS NULL OR actor_user_id <> recipient_user_id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS notification_outbox_event_recipient_uidx ON notification_outbox (event_kind, entity_id, recipient_user_id)`,
  `CREATE INDEX IF NOT EXISTS notification_outbox_dispatch_idx ON notification_outbox (status, available_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS notification_outbox_lock_idx ON notification_outbox (status, locked_at)`,
  `CREATE INDEX IF NOT EXISTS notification_outbox_recipient_idx ON notification_outbox (tenant_id, recipient_user_id, created_at)`,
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
  `CREATE TABLE IF NOT EXISTS message_reports (
    id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    reason TEXT NOT NULL CHECK (reason IN ('spam','harassment','sensitive','data_leak','other')),
    details TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','resolved','dismissed')),
    resolution TEXT,
    reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    client_nonce TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    resolved_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS message_reports_reporter_message_uidx ON message_reports (reporter_id, message_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS message_reports_nonce_uidx ON message_reports (tenant_id, reporter_id, client_nonce)`,
  `CREATE INDEX IF NOT EXISTS message_reports_tenant_status_created_idx ON message_reports (tenant_id, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS message_reports_conversation_idx ON message_reports (conversation_id)`,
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
  `CREATE TABLE IF NOT EXISTS feature_flags (
    tenant_id TEXT NOT NULL,
    key TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
    description TEXT NOT NULL DEFAULT '',
    updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT feature_flags_pk PRIMARY KEY (tenant_id, key)
  )`,
  `CREATE INDEX IF NOT EXISTS feature_flags_tenant_updated_idx ON feature_flags (tenant_id, updated_at)`,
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
  const columns = await d1
    .prepare("PRAGMA table_info(conversations)")
    .all<{ name: string }>();
  if (!columns.results.some((column) => column.name === "room_type")) {
    await d1
      .prepare(
        "ALTER TABLE conversations ADD COLUMN room_type TEXT NOT NULL DEFAULT 'chat' CHECK (room_type IN ('chat','meeting'))",
      )
      .run();
    await d1
      .prepare(
        "UPDATE conversations SET room_type = 'meeting' WHERE kind = 'customer'",
      )
      .run();
  }
}
