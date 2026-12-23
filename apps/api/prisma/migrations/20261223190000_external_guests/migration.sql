ALTER TABLE "TenantFeatureFlag"
  DROP CONSTRAINT "TenantFeatureFlag_key_check",
  ADD CONSTRAINT "TenantFeatureFlag_key_check"
    CHECK ("key" IN ('voice_messages', 'video_messages', 'message_forwarding', 'external_guests'));
