-- AlterTable
ALTER TABLE "Chat" ADD COLUMN "directKey" CHAR(64);

-- CreateIndex
CREATE UNIQUE INDEX "Chat_tenantId_directKey_key"
  ON "Chat"("tenantId", "directKey");
