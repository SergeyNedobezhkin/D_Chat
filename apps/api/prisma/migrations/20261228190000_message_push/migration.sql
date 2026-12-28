-- CreateTable
CREATE TABLE "PushSubscription" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "endpointHash" CHAR(64) NOT NULL,
    "endpoint" VARCHAR(2048) NOT NULL,
    "p256dh" VARCHAR(87) NOT NULL,
    "auth" VARCHAR(22) NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PushIntent" (
    "tenantId" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "cursor" UUID,
    "complete" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PushIntent_pkey" PRIMARY KEY ("tenantId","messageId")
);

-- CreateTable
CREATE TABLE "PushDelivery" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease" UUID,
    "code" VARCHAR(32),

    CONSTRAINT "PushDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PushSubscription_endpointHash_key" ON "PushSubscription"("endpointHash");

-- CreateIndex
CREATE INDEX "PushSubscription_tenantId_id_idx" ON "PushSubscription"("tenantId", "id");

-- CreateIndex
CREATE INDEX "PushSubscription_expiresAt_idx" ON "PushSubscription"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "PushSubscription_tenantId_userId_id_key" ON "PushSubscription"("tenantId", "userId", "id");

-- CreateIndex
CREATE INDEX "PushIntent_complete_createdAt_idx" ON "PushIntent"("complete", "createdAt");

-- CreateIndex
CREATE INDEX "PushDelivery_tenantId_userId_subscriptionId_idx" ON "PushDelivery"("tenantId", "userId", "subscriptionId");

-- CreateIndex
CREATE INDEX "PushDelivery_status_nextAt_idx" ON "PushDelivery"("status", "nextAt");

-- CreateIndex
CREATE UNIQUE INDEX "PushDelivery_tenantId_messageId_subscriptionId_key" ON "PushDelivery"("tenantId", "messageId", "subscriptionId");

-- AddForeignKey
ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "User"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PushIntent" ADD CONSTRAINT "PushIntent_tenantId_messageId_fkey" FOREIGN KEY ("tenantId", "messageId") REFERENCES "Message"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PushDelivery" ADD CONSTRAINT "PushDelivery_tenantId_messageId_fkey" FOREIGN KEY ("tenantId", "messageId") REFERENCES "PushIntent"("tenantId", "messageId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PushDelivery" ADD CONSTRAINT "PushDelivery_tenantId_userId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "userId", "subscriptionId") REFERENCES "PushSubscription"("tenantId", "userId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PushDelivery" ADD CONSTRAINT "PushDelivery_state_check"
  CHECK ("attempts" BETWEEN 0 AND 5 AND "status" IN ('PENDING','FAILED','SENT','SKIPPED')
    AND ("lease" IS NULL OR "status" = 'PENDING'));
CREATE INDEX "PushIntent_retention_idx" ON "PushIntent" ("createdAt");
