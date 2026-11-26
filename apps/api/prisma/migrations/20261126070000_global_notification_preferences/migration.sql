CREATE TABLE "GlobalNotificationPreference" (
    "tenantId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "pushEnabled" BOOLEAN NOT NULL DEFAULT true,
    "messageNotifications" BOOLEAN NOT NULL DEFAULT true,
    "callNotifications" BOOLEAN NOT NULL DEFAULT true,
    "showPreviews" BOOLEAN NOT NULL DEFAULT false,
    "soundEnabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GlobalNotificationPreference_pkey" PRIMARY KEY ("tenantId", "userId")
);

ALTER TABLE "GlobalNotificationPreference"
    ADD CONSTRAINT "GlobalNotificationPreference_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GlobalNotificationPreference"
    ADD CONSTRAINT "GlobalNotificationPreference_tenantId_userId_fkey"
    FOREIGN KEY ("tenantId", "userId") REFERENCES "User"("tenantId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;
