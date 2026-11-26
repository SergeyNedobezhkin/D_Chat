-- CreateTable
CREATE TABLE "MessageReport" (
    "id" TEXT NOT NULL,
    "tenantId" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "reporterId" UUID NOT NULL,
    "reason" VARCHAR(30) NOT NULL,
    "details" VARCHAR(1000),
    "status" VARCHAR(20) NOT NULL DEFAULT 'open',
    "resolution" TEXT,
    "reviewedBy" UUID,
    "clientNonce" VARCHAR(100),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "MessageReport_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MessageReport_reason_check" CHECK ("reason" IN ('spam', 'harassment', 'sensitive', 'data_leak', 'other')),
    CONSTRAINT "MessageReport_status_check" CHECK ("status" IN ('open', 'reviewing', 'resolved', 'dismissed')),
    CONSTRAINT "MessageReport_nonce_check" CHECK ("clientNonce" IS NULL OR char_length("clientNonce") BETWEEN 8 AND 100)
);

-- CreateIndex
CREATE UNIQUE INDEX "MessageReport_tenantId_reporterId_messageId_key" ON "MessageReport"("tenantId", "reporterId", "messageId");

-- CreateIndex
CREATE UNIQUE INDEX "MessageReport_tenantId_reporterId_clientNonce_key" ON "MessageReport"("tenantId", "reporterId", "clientNonce");

-- CreateIndex
CREATE INDEX "MessageReport_tenantId_status_createdAt_idx" ON "MessageReport"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "MessageReport_conversationId_idx" ON "MessageReport"("conversationId");

-- AddForeignKey
ALTER TABLE "MessageReport" ADD CONSTRAINT "MessageReport_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReport" ADD CONSTRAINT "MessageReport_tenantId_conversationId_fkey" FOREIGN KEY ("tenantId", "conversationId") REFERENCES "Chat"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReport" ADD CONSTRAINT "MessageReport_tenantId_messageId_fkey" FOREIGN KEY ("tenantId", "messageId") REFERENCES "Message"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReport" ADD CONSTRAINT "MessageReport_tenantId_reporterId_fkey" FOREIGN KEY ("tenantId", "reporterId") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReport" ADD CONSTRAINT "MessageReport_tenantId_reviewedBy_fkey" FOREIGN KEY ("tenantId", "reviewedBy") REFERENCES "User"("tenantId", "id") ON DELETE SET NULL ("reviewedBy") ON UPDATE CASCADE;
