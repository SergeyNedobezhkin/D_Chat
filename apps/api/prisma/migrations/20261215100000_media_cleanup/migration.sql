CREATE TABLE "MediaCleanup" (
    "objectKey" TEXT PRIMARY KEY,
    "tenantId" UUID NOT NULL,
    "retryAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "MediaCleanup_retryAt_idx" ON "MediaCleanup" ("retryAt");

-- Keep the private key in the same commit, including FK cascades.
CREATE FUNCTION enqueue_media_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'AVAILABLE' THEN
    INSERT INTO "MediaCleanup" ("objectKey", "tenantId")
      VALUES (OLD."objectKey", OLD."tenantId") ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER media_delete_cleanup AFTER DELETE ON "MediaObject"
  FOR EACH ROW EXECUTE FUNCTION enqueue_media_cleanup();
CREATE TRIGGER media_retire_cleanup AFTER UPDATE OF status ON "MediaObject"
  FOR EACH ROW WHEN (NEW.status = 'DELETED') EXECUTE FUNCTION enqueue_media_cleanup();
