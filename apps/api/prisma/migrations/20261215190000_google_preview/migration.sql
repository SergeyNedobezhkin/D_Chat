-- Local authentication always requires a real password hash.
ALTER TABLE "User" ALTER COLUMN "passwordHash" DROP NOT NULL;

CREATE TABLE "AuthIdentity" (
  "tenantId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "provider" VARCHAR(16) NOT NULL,
  "activatedAt" TIMESTAMP(3),
  "subject" VARCHAR(255) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("provider","subject"),
  CONSTRAINT "AuthIdentity_tenantId_userId_fkey" FOREIGN KEY ("tenantId","userId")
    REFERENCES "User"("tenantId","id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AuthIdentity_tenantId_userId_provider_key"
  ON "AuthIdentity"("tenantId","userId","provider");

CREATE TABLE "OAuthFlow" (
  "stateHash" CHAR(64) PRIMARY KEY,
  "tenantId" UUID NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "provider" VARCHAR(16) NOT NULL,
  "bindingHash" CHAR(64) NOT NULL,
  "nonceHash" CHAR(64) NOT NULL,
  "verifier" TEXT NOT NULL,
  "callback" TEXT NOT NULL,
  "returnTo" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "OAuthFlow_expiresAt_idx" ON "OAuthFlow"("expiresAt");
