import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { MediaObject } from "@prisma/client";
import { PrismaService } from "../../database/prisma.service";
import { inspect, ready } from "./clam";
import { MediaStorage } from "./storage";

type Job = MediaObject & { exhausted: boolean };

@Injectable()
export class ScanService {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private prisma: PrismaService, private storage: MediaStorage, private config: ConfigService) {}

  onModuleInit() {
    if (this.config.get("DCHAT_S3_ENDPOINT")) {
      this.timer = setInterval(() => void this.tick(), 300);
      this.timer.unref();
    }
  }

  onModuleDestroy() { clearInterval(this.timer); }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try { await this.runOne(); }
    catch { Logger.warn("Scan queue deferred", "ScanService"); }
    finally { this.running = false; }
  }

  async runOne() {
    await this.prisma.$executeRaw`UPDATE "MediaObject" SET status='DELETED', "deletedAt"=NOW()
      WHERE id IN (SELECT id FROM "MediaObject" WHERE "copyUntil" <= NOW() AND status='AVAILABLE'
        LIMIT 10 FOR UPDATE SKIP LOCKED)`;
    const [job] = await this.prisma.$queryRaw<Job[]>`
      WITH due AS (
        SELECT id, "scanAttempts" >= 3 AS exhausted FROM "MediaObject"
        WHERE status='AVAILABLE' AND "scanStatus"='PENDING' AND "scanNextAt" <= NOW()
          AND ("scanLeaseUntil" IS NULL OR "scanLeaseUntil" <= NOW())
        ORDER BY "scanNextAt", id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE "MediaObject" m SET "scanAttempts"=LEAST("scanAttempts"+1,3),
        "scanLease"=${randomUUID()}::uuid, "scanLeaseUntil"=NOW()+interval '20 seconds'
      FROM due WHERE m.id=due.id RETURNING m.*, due.exhausted`;
    if (!job) return;
    let result: "CLEAN" | "INFECTED" | "SCAN_FAILED" = "SCAN_FAILED";
    if (!job.exhausted) {
      try {
        const signal = AbortSignal.timeout(14000);
        await ready(signal);
        result = await inspect(job, await this.storage.get(job.objectKey, job.size, undefined, signal), signal);
      } catch {
        if (job.scanAttempts < 3) {
          await this.prisma.mediaObject.updateMany({
            where: { id: job.id, status: "AVAILABLE", scanStatus: "PENDING", scanLease: job.scanLease },
            data: { scanLease: null, scanLeaseUntil: null, scanNextAt: new Date(Date.now() + 1000 * job.scanAttempts) },
          });
          return;
        }
      }
    }
    await this.finish(job, result);
  }

  private async finish(job: Job, result: "CLEAN" | "INFECTED" | "SCAN_FAILED") {
    const { id, tenantId, uploaderId, objectKey, scanLease } = job;
    await this.prisma.$transaction(async tx => {
      const avatar = job.purpose === "AVATAR";
      if (avatar) {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id=${uploaderId}::uuid FOR UPDATE`;
      }
      const [current] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "MediaObject"
        WHERE id=${id}::uuid AND status='AVAILABLE' AND "scanStatus"='PENDING'
          AND "scanLease"=${scanLease}::uuid AND "scanLeaseUntil">clock_timestamp() FOR UPDATE`;
      if (!current) return;
      if (avatar && result === "CLEAN") {
        const changed = await tx.user.updateMany({
          where: { id: uploaderId, tenantId, status: "ACTIVE", tenant: { status: "ACTIVE" } },
          data: { avatarUrl: "/" + this.config.getOrThrow<string>("API_PREFIX") + "/users/" + uploaderId + "/avatar" },
        });
        if (!changed.count) result = "SCAN_FAILED";
        else {
          await tx.mediaObject.updateMany({
            where: { tenantId, uploaderId, purpose: "AVATAR", status: "AVAILABLE", scanStatus: "CLEAN" },
            data: { status: "DELETED", deletedAt: new Date() },
          });
          await tx.auditLog.create({ data: {
            tenantId, actorId: uploaderId, action: "profile.avatar.updated", resourceType: "user", resourceId: uploaderId,
          } });
        }
      }
      await tx.mediaObject.update({ where: { id }, data: {
        scanStatus: result, scanLease: null, scanLeaseUntil: null,
      } });
      if (result !== "CLEAN") await tx.mediaCleanup.upsert({
        where: { objectKey }, create: { tenantId, objectKey }, update: {},
      });
      await tx.auditLog.create({ data: {
        tenantId, actorId: uploaderId, action: "media.scan", resourceType: "media", resourceId: id,
        metadata: { result, attempts: job.scanAttempts },
      } });
    });
  }
}
