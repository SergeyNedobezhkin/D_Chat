import { HttpException, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Prisma, User } from "@prisma/client";
import * as argon2 from "argon2";
import { createHmac } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { RedisService } from "../redis/redis.service";
import { credential, digest, issueRecovery, purpose, recoveryUrl } from "./recovery-protocol";
import { VerificationMailService } from "./verification-mail.service";

type Context = { organizationSlug: string; origin: string; ip: string; requestId: string };
type Binding = { tenantId: string; userId: string };
type Tx = Prisma.TransactionClient;
const timeout = 15_000;

@Injectable()
export class RecoveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
    private readonly mail: VerificationMailService,
  ) {}

  private get key() {
    return this.config.getOrThrow<string>("DCHAT_AUTH_SECRET");
  }

  private async limit(scope: string, value: string, max: number, seconds: number) {
    const hash = createHmac("sha256", this.key).update(scope + ":" + value).digest("hex");
    const result = await this.redis.consumeFixedWindow("recovery:" + scope + ":" + hash, max, seconds);
    if (!result.allowed && scope !== "cooldown") throw new HttpException("Too many requests", 429);
    return result.allowed;
  }

  private async lock(tx: Tx, binding: Binding, slug: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT u.id FROM "User" u JOIN "Tenant" t ON t.id = u."tenantId"
      WHERE u.id = ${binding.userId}::uuid AND t.id = ${binding.tenantId}::uuid
        AND t.slug = ${slug} AND t.status = 'ACTIVE' AND u.status = 'ACTIVE'
        AND u."passwordHash" IS NOT NULL FOR UPDATE OF u FOR SHARE OF t`;
    if (!rows.length) return null;
    return tx.user.findUnique({ where: { id: binding.userId } });
  }

  private audit(tx: Tx, { tenantId, userId }: Binding, requestId: string, result: string) {
    return tx.auditLog.create({ data: {
      tenantId, action: "auth.recovery." + result, resourceType: "user", resourceId: userId,
      metadata: { requestId, result },
    } });
  }

  async request(input: Context & { email: string }) {
    const { email, organizationSlug, requestId, origin } = input;
    this.mail.assertConfigured();
    await this.limit("request-ip", input.ip, 20, 60);
    const account = organizationSlug + ":" + email;
    await this.limit("account", account, 4, 3600);
    if (!await this.limit("cooldown", account, 1, 60)) return;

    const matches = await this.prisma.user.findMany({
      where: { email, tenant: { slug: organizationSlug } },
      select: { id: true, tenantId: true }, take: 2,
    });
    const [match] = matches;
    if (!match || matches.length !== 1) return;
    const binding = { tenantId: match.tenantId, userId: match.id };
    const challenge = await this.prisma.$transaction(async tx => {
      const current = await this.lock(tx, binding, organizationSlug);
      if (!current?.passwordHash || current.email !== email) {
        await this.audit(tx, binding, requestId, "ineligible");
        return null;
      }
      const issued = issueRecovery(current, this.key, origin);
      await tx.passwordRecovery.upsert({
        where: { tenantId_userId: binding }, create: issued.row, update: issued.row,
      });
      await this.audit(tx, binding, requestId, "requested");
      return issued;
    }, { timeout });

    // Never expose provider latency or delivery outcome. Pending rows are unusable,
    // including after a crash. A late reply cannot activate/remove a newer link.
    if (challenge) {
      const link = recoveryUrl(origin, challenge.secret);
      void this.deliver(email, link, challenge.row, requestId).catch(() => undefined);
    }
  }

  private async deliver(email: string, link: string, row: Binding & { secretHash: string }, requestId: string) {
    const sent = await this.mail.sendRecovery(email, link, row.secretHash);
    const where = { secretHash: row.secretHash, sentAt: null };
    await this.prisma.$transaction(async tx => {
      const result = sent
        ? await tx.passwordRecovery.updateMany({ where, data: { sentAt: new Date() } })
        : await tx.passwordRecovery.deleteMany({ where });
      if (result.count) await this.audit(tx, row, requestId, sent ? "sent" : "delivery_failed");
    }, { timeout });
  }

  async reset(input: Context & { secret: string; password: string }) {
    await this.limit("reset-ip", input.ip, 20, 60);
    const secretHash = digest(input.secret);
    await this.limit("challenge", secretHash, 5, 900);
    const row = await this.prisma.passwordRecovery.findUnique({ where: { secretHash } });
    if (!row) return false;
    const { userId, tenantId } = row;
    const passwordHash = await argon2.hash(input.password);
    return this.prisma.$transaction(async tx => {
      const current = await this.lock(tx, row, input.organizationSlug);
      const now = new Date();
      if (!current?.passwordHash || !await this.consume(tx, current, input.origin, secretHash, now)) {
        await this.audit(tx, row, input.requestId, "rejected");
        return false;
      }
      await tx.user.update({
        where: { id: userId }, data: { passwordHash, tokenVersion: { increment: 1 } },
      });
      await tx.refreshToken.updateMany({
        where: { tenantId, userId, revokedAt: null }, data: { revokedAt: now },
      });
      await this.audit(tx, row, input.requestId, "success");
      return true;
    }, { timeout });
  }

  private async consume(tx: Tx, user: User, origin: string, secretHash: string, now: Date) {
    const result = await tx.passwordRecovery.updateMany({
      where: {
        secretHash, tenantId: user.tenantId, userId: user.id, purpose,
        credential: credential(user, this.key, origin), sentAt: { not: null },
        consumedAt: null, expiresAt: { gt: now },
      },
      data: { consumedAt: now },
    });
    return result.count === 1;
  }
}
