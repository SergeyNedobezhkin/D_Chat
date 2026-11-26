-- CreateTable
CREATE TABLE "UserConversationPin" (
    "tenantId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "chatId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserConversationPin_pkey" PRIMARY KEY ("userId", "chatId")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserConversationPin_tenantId_userId_position_key" ON "UserConversationPin"("tenantId", "userId", "position");

-- AddForeignKey
ALTER TABLE "UserConversationPin" ADD CONSTRAINT "UserConversationPin_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserConversationPin" ADD CONSTRAINT "UserConversationPin_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "User"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserConversationPin" ADD CONSTRAINT "UserConversationPin_tenantId_chatId_fkey" FOREIGN KEY ("tenantId", "chatId") REFERENCES "Chat"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
