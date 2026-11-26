-- CreateTable
CREATE TABLE "ConversationPin" (
    "tenantId" UUID NOT NULL,
    "chatId" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "pinnedById" UUID NOT NULL,
    "pinnedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConversationPin_pkey" PRIMARY KEY ("tenantId", "chatId")
);

-- CreateIndex
CREATE INDEX "ConversationPin_tenantId_messageId_idx" ON "ConversationPin"("tenantId", "messageId");

-- CreateIndex
CREATE INDEX "ConversationPin_tenantId_pinnedById_idx" ON "ConversationPin"("tenantId", "pinnedById");

-- AddForeignKey
ALTER TABLE "ConversationPin" ADD CONSTRAINT "ConversationPin_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationPin" ADD CONSTRAINT "ConversationPin_tenantId_chatId_fkey" FOREIGN KEY ("tenantId", "chatId") REFERENCES "Chat"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationPin" ADD CONSTRAINT "ConversationPin_tenantId_messageId_fkey" FOREIGN KEY ("tenantId", "messageId") REFERENCES "Message"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationPin" ADD CONSTRAINT "ConversationPin_tenantId_pinnedById_fkey" FOREIGN KEY ("tenantId", "pinnedById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
