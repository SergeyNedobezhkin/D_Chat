-- AlterTable
ALTER TABLE "Message" ADD COLUMN "forwardedFromMessageId" UUID;

-- CreateIndex
CREATE INDEX "Message_tenantId_forwardedFromMessageId_idx"
ON "Message"("tenantId", "forwardedFromMessageId");

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_forwardedFromMessageId_fkey"
  FOREIGN KEY ("tenantId", "forwardedFromMessageId")
  REFERENCES "Message"("tenantId", "id")
  ON DELETE SET NULL ("forwardedFromMessageId") ON UPDATE CASCADE;
