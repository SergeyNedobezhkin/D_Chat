-- CreateEnum
CREATE TYPE "MediaPurpose" AS ENUM ('ATTACHMENT', 'VOICE', 'VIDEO_MESSAGE', 'AVATAR');

-- CreateEnum
CREATE TYPE "MediaStatus" AS ENUM ('AVAILABLE', 'DELETED');

-- AlterEnum
ALTER TYPE "MessageKind" ADD VALUE 'VIDEO';

-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "mediaId" UUID;

-- CreateTable
CREATE TABLE "MediaObject" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "chatId" UUID,
    "uploaderId" UUID NOT NULL,
    "objectKey" TEXT NOT NULL,
    "fileName" VARCHAR(180) NOT NULL,
    "mimeType" VARCHAR(255) NOT NULL,
    "size" INTEGER NOT NULL,
    "durationMs" INTEGER,
    "purpose" "MediaPurpose" NOT NULL,
    "status" "MediaStatus" NOT NULL DEFAULT 'AVAILABLE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "MediaObject_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MediaObject_objectKey_key" ON "MediaObject"("objectKey");

-- CreateIndex
CREATE INDEX "MediaObject_tenantId_chatId_status_createdAt_idx" ON "MediaObject"("tenantId", "chatId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "MediaObject_tenantId_uploaderId_idx" ON "MediaObject"("tenantId", "uploaderId");

-- CreateIndex
CREATE UNIQUE INDEX "MediaObject_tenantId_chatId_id_key" ON "MediaObject"("tenantId", "chatId", "id");

-- CreateIndex
CREATE INDEX "Message_tenantId_chatId_mediaId_idx" ON "Message"("tenantId", "chatId", "mediaId");

-- AddForeignKey
ALTER TABLE "MediaObject" ADD CONSTRAINT "MediaObject_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaObject" ADD CONSTRAINT "MediaObject_tenantId_uploaderId_fkey" FOREIGN KEY ("tenantId", "uploaderId") REFERENCES "User"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaObject" ADD CONSTRAINT "MediaObject_tenantId_chatId_fkey" FOREIGN KEY ("tenantId", "chatId") REFERENCES "Chat"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_tenantId_chatId_mediaId_fkey" FOREIGN KEY ("tenantId", "chatId", "mediaId") REFERENCES "MediaObject"("tenantId", "chatId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "MediaObject"
  ADD CONSTRAINT "MediaObject_scope_check"
    CHECK (("purpose" = 'AVATAR') = ("chatId" IS NULL)),
  ADD CONSTRAINT "MediaObject_size_check"
    CHECK ("size" BETWEEN 1 AND CASE "purpose"
      WHEN 'AVATAR' THEN 5242880
      WHEN 'VOICE' THEN 26214400
      ELSE 104857600 END),
  ADD CONSTRAINT "MediaObject_duration_check"
    CHECK ("durationMs" IS NULL OR ("purpose" <> 'AVATAR' AND "durationMs" BETWEEN 1 AND 21600000)),
  ADD CONSTRAINT "MediaObject_deleted_check"
    CHECK (("status" = 'DELETED') = ("deletedAt" IS NOT NULL));

CREATE UNIQUE INDEX "MediaObject_active_avatar_key"
  ON "MediaObject" ("tenantId", "uploaderId")
  WHERE "purpose" = 'AVATAR' AND "status" = 'AVAILABLE';
