CREATE TABLE IF NOT EXISTS d1_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0000_dear_black_crow.sql'
WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversations')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'members')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'receipts')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'audit_log')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'crm_outbox');

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0001_rapid_wendigo.sql'
WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'message_reactions')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'operation_requests')
  AND EXISTS (
    SELECT 1 FROM sqlite_master
    WHERE type = 'index' AND name = 'messages_tenant_conversation_sender_status_idx'
  );

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0002_black_mastermind.sql'
WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tenants');

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0003_messy_dark_phoenix.sql'
WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'auth_accounts')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'auth_sessions')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'oauth_flows')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'auth_rate_limits')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'auth_requests');

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0004_curvy_squadron_supreme.sql'
WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'feature_flags')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'invitations')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'media_objects')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'message_reports')
  AND EXISTS (SELECT 1 FROM pragma_table_info('messages') WHERE name = 'forwarded_from_id')
  AND EXISTS (SELECT 1 FROM pragma_table_info('messages') WHERE name = 'media_id');

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0005_huge_marvex.sql'
WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'calls')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'call_participants')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'call_events');

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0006_free_vertigo.sql'
WHERE EXISTS (
    SELECT 1 FROM sqlite_master
    WHERE type = 'index' AND name = 'calls_active_expiry_idx'
  )
  AND EXISTS (
    SELECT 1 FROM sqlite_master
    WHERE type = 'index' AND name = 'calls_tenant_active_expiry_idx'
  )
  AND EXISTS (
    SELECT 1 FROM sqlite_master
    WHERE type = 'index' AND name = 'call_events_tenant_expiry_idx'
  );

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0007_tough_swordsman.sql'
WHERE EXISTS (
    SELECT 1 FROM pragma_table_info('users')
    WHERE name = 'avatar_object_key'
  )
  AND EXISTS (
    SELECT 1 FROM pragma_table_info('users')
    WHERE name = 'presence_state'
  )
  AND EXISTS (
    SELECT 1 FROM pragma_table_info('users')
    WHERE name = 'chat_density'
  )
  AND EXISTS (
    SELECT 1 FROM pragma_table_info('users')
    WHERE name = 'call_hd_video'
  );

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0008_dapper_sunset_bain.sql'
WHERE EXISTS (
    SELECT 1 FROM pragma_table_info('conversations')
    WHERE name = 'room_type'
  );

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0009_sturdy_tusk.sql'
WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'contacts')
  AND EXISTS (
    SELECT 1 FROM sqlite_master
    WHERE type = 'index' AND name = 'contacts_tenant_owner_idx'
  );

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0010_sad_gorgon.sql'
WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'push_subscriptions')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notification_preferences')
  AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversation_notification_preferences')
  AND EXISTS (
    SELECT 1 FROM sqlite_master
    WHERE type = 'index' AND name = 'push_subscriptions_endpoint_hash_uidx'
  );

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0011_curvy_moondragon.sql'
WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notification_outbox')
  AND EXISTS (
    SELECT 1 FROM sqlite_master
    WHERE type = 'index' AND name = 'notification_outbox_event_recipient_uidx'
  );

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0012_nice_abomination.sql'
WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversation_pins')
  AND EXISTS (
    SELECT 1 FROM sqlite_master
    WHERE type = 'index' AND name = 'conversation_pins_message_idx'
  );

INSERT OR IGNORE INTO d1_migrations (name)
SELECT '0013_woozy_king_bedlam.sql'
WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user_conversation_pins')
  AND EXISTS (
    SELECT 1 FROM sqlite_master
    WHERE type = 'index' AND name = 'user_conversation_pins_user_position_uidx'
  );
