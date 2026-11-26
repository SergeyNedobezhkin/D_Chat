CREATE TABLE "Contact" (
    "tenantId" UUID NOT NULL,
    "ownerUserId" UUID NOT NULL,
    "contactUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Contact_pkey" PRIMARY KEY ("tenantId", "ownerUserId", "contactUserId")
);

CREATE INDEX "Contact_tenantId_contactUserId_idx" ON "Contact"("tenantId", "contactUserId");

ALTER TABLE "Contact"
    ADD CONSTRAINT "Contact_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Contact"
    ADD CONSTRAINT "Contact_tenantId_ownerUserId_fkey"
    FOREIGN KEY ("tenantId", "ownerUserId") REFERENCES "User"("tenantId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Contact"
    ADD CONSTRAINT "Contact_tenantId_contactUserId_fkey"
    FOREIGN KEY ("tenantId", "contactUserId") REFERENCES "User"("tenantId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;
