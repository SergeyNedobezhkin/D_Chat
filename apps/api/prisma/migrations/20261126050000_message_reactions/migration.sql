-- CreateTable
CREATE TABLE "MessageReaction" (
    "tenantId" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "emoji" VARCHAR(16) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MessageReaction_pkey" PRIMARY KEY ("tenantId", "messageId", "userId", "emoji"),
    CONSTRAINT "MessageReaction_emoji_check" CHECK (char_length("emoji") BETWEEN 1 AND 16)
);

-- CreateTable
CREATE TABLE "OperationRequest" (
    "tenantId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "scope" VARCHAR(160) NOT NULL,
    "clientNonce" VARCHAR(100) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "entityId" UUID NOT NULL,
    "outboxEventId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OperationRequest_pkey" PRIMARY KEY ("tenantId", "actorId", "scope", "clientNonce"),
    CONSTRAINT "OperationRequest_scope_check" CHECK (char_length("scope") BETWEEN 1 AND 160),
    CONSTRAINT "OperationRequest_nonce_check" CHECK (char_length("clientNonce") BETWEEN 8 AND 100)
);

-- CreateIndex
CREATE INDEX "MessageReaction_tenantId_messageId_idx" ON "MessageReaction"("tenantId", "messageId");

-- CreateIndex
CREATE INDEX "MessageReaction_tenantId_userId_idx" ON "MessageReaction"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "OperationRequest_tenantId_expiresAt_idx" ON "OperationRequest"("tenantId", "expiresAt");

-- AddForeignKey
ALTER TABLE "MessageReaction" ADD CONSTRAINT "MessageReaction_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReaction" ADD CONSTRAINT "MessageReaction_tenantId_messageId_fkey" FOREIGN KEY ("tenantId", "messageId") REFERENCES "Message"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReaction" ADD CONSTRAINT "MessageReaction_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "User"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationRequest" ADD CONSTRAINT "OperationRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationRequest" ADD CONSTRAINT "OperationRequest_tenantId_actorId_fkey" FOREIGN KEY ("tenantId", "actorId") REFERENCES "User"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
