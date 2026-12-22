CREATE TABLE "TenantFeatureFlag" (
  "tenantId" UUID NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "key" VARCHAR(32) NOT NULL CHECK ("key" IN ('voice_messages', 'video_messages', 'message_forwarding')),
  "enabled" BOOLEAN NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "updatedBy" UUID NOT NULL,
  PRIMARY KEY ("tenantId", "key"),
  FOREIGN KEY ("tenantId", "updatedBy") REFERENCES "User"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);
