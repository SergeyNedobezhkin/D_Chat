BEGIN;
CREATE TYPE "MediaScanStatus" AS ENUM ('PENDING','CLEAN','INFECTED','SCAN_FAILED');
ALTER TABLE "MediaObject"
  ADD COLUMN "scanStatus" "MediaScanStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "scanAttempts" INTEGER NOT NULL DEFAULT 0 CHECK ("scanAttempts" BETWEEN 0 AND 3),
  ADD COLUMN "scanNextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "scanLease" UUID,
  ADD COLUMN "scanLeaseUntil" TIMESTAMP(3),
  ADD COLUMN "copyUntil" TIMESTAMP(3),
  ADD CONSTRAINT media_lease_pair CHECK (("scanLease" IS NULL) = ("scanLeaseUntil" IS NULL)
    AND ("scanLease" IS NULL OR "scanStatus" = 'PENDING'));
CREATE INDEX media_scan_due ON "MediaObject" ("scanNextAt", id)
  WHERE status = 'AVAILABLE' AND "scanStatus" = 'PENDING';
CREATE INDEX media_copy_due ON "MediaObject" ("copyUntil") WHERE "copyUntil" IS NOT NULL AND status = 'AVAILABLE';
-- One readable avatar and at most one replacement under review.
DROP INDEX "MediaObject_active_avatar_key";
CREATE UNIQUE INDEX "MediaObject_active_avatar_key" ON "MediaObject" ("tenantId","uploaderId","scanStatus")
  WHERE purpose = 'AVATAR' AND status = 'AVAILABLE' AND "scanStatus" IN ('CLEAN','PENDING');
COMMIT;
