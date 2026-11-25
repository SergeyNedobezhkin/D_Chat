-- AlterTable
ALTER TABLE "Chat" ADD COLUMN "clientNonce" VARCHAR(100);
ALTER TABLE "Chat" ADD COLUMN "clientRequestHash" CHAR(64);

-- CreateIndex
CREATE UNIQUE INDEX "Chat_tenantId_createdById_clientNonce_key"
  ON "Chat"("tenantId", "createdById", "clientNonce");
