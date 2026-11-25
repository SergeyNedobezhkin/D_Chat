-- AlterTable
ALTER TABLE "Invitation" ADD COLUMN "chatId" UUID;

-- CreateIndex
CREATE INDEX "Invitation_tenantId_chatId_status_idx" ON "Invitation"("tenantId", "chatId", "status");

-- AddForeignKey
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_tenantId_chatId_fkey"
  FOREIGN KEY ("tenantId", "chatId") REFERENCES "Chat"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
