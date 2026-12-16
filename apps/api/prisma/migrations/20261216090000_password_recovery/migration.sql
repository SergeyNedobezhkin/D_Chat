CREATE TABLE "PasswordRecovery" (
  "secretHash" CHAR(64) PRIMARY KEY,
  "tenantId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "purpose" VARCHAR(32) NOT NULL CHECK ("purpose" = 'password-reset'),
  "credential" CHAR(64) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "sentAt" TIMESTAMP(3),
  "consumedAt" TIMESTAMP(3),
  CONSTRAINT "PasswordRecovery_tenantId_userId_fkey" FOREIGN KEY ("tenantId","userId")
    REFERENCES "User"("tenantId","id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PasswordRecovery_tenantId_userId_key" ON "PasswordRecovery"("tenantId","userId");
CREATE INDEX "PasswordRecovery_expiresAt_idx" ON "PasswordRecovery"("expiresAt");
