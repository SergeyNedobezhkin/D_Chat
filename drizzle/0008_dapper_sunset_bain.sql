-- `room_type` is added and backfilled by initializeSchema(), which first
-- inspects PRAGMA table_info(conversations). Keeping this migration as a
-- marker makes it safe for databases where a previous runtime already added
-- the compatibility column before Wrangler recorded migration 0008.
SELECT 1;
