-- CreateEnum
CREATE TYPE "ConversationNotificationMode" AS ENUM ('all', 'mentions', 'muted');

-- CreateTable
CREATE TABLE "ConversationNotificationPreference" (
    "tenantId" UUID NOT NULL,
    "chatId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "mode" "ConversationNotificationMode" NOT NULL DEFAULT 'all',
    "callNotifications" BOOLEAN NOT NULL DEFAULT true,
    "mutedUntil" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConversationNotificationPreference_pkey" PRIMARY KEY ("chatId", "userId")
);

-- CreateIndex
CREATE INDEX "ConversationNotificationPreference_tenantId_userId_idx" ON "ConversationNotificationPreference"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "ConversationNotificationPreference_tenantId_chatId_idx" ON "ConversationNotificationPreference"("tenantId", "chatId");

-- AddForeignKey
ALTER TABLE "ConversationNotificationPreference" ADD CONSTRAINT "ConversationNotificationPreference_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationNotificationPreference" ADD CONSTRAINT "ConversationNotificationPreference_tenantId_chatId_fkey" FOREIGN KEY ("tenantId", "chatId") REFERENCES "Chat"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationNotificationPreference" ADD CONSTRAINT "ConversationNotificationPreference_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "User"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
