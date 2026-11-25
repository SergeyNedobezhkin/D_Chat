-- AlterTable
ALTER TABLE "ChatMember" ADD COLUMN "canPost" BOOLEAN NOT NULL DEFAULT true;

-- Preserve read-only membership for channels that existed before this migration.
UPDATE "ChatMember" AS cm
SET "canPost" = FALSE
FROM "Chat" AS c
WHERE c."tenantId" = cm."tenantId"
  AND c."id" = cm."chatId"
  AND c."type" = 'CHANNEL'
  AND cm."role" NOT IN ('OWNER', 'ADMIN');
