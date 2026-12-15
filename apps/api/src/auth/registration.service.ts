import type {
  AuthSessionResponse,
  RegistrationResponse,
} from "@d-chat/contracts";
import { HttpException, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma, type User } from "@prisma/client";
import * as argon2 from "argon2";
import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

import { PrismaService } from "../database/prisma.service";
import { RedisService } from "../redis/redis.service";
import type { RegisterDto } from "./dto/register.dto";
import type { VerifyEmailDto } from "./dto/verify-email.dto";
import { AuthService } from "./auth.service";
import { VerificationMailService } from "./verification-mail.service";

const AUTH_REQUEST_RETENTION_MS = 24 * 60 * 60 * 1000;
const VERIFICATION_TTL_MS = 15 * 60 * 1000;
const REGISTRATION_SCOPE = "local.register";

export type RegistrationResult =
  | RegistrationResponse
  | (AuthSessionResponse & { deduplicated: boolean });

interface LockedVerification {
  challengeHash: string;
  tenantId: string;
  userId: string;
  passwordHash: string;
  codeHash: string;
  expiresAt: Date;
  attempts: number;
  consumedAt: Date | null;
}

@Injectable()
export class RegistrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
    private readonly mail: VerificationMailService,
    private readonly auth: AuthService,
  ) {}

  async register(
    input: RegisterDto,
    ipAddress: string,
  ): Promise<RegistrationResult> {
    const email = input.email.trim().toLowerCase();
    const displayName = input.displayName.trim();
    const organizationSlug = input.organizationSlug?.trim().toLowerCase();
    if (input.password.trim().length < 12) {
      throw this.error(400, "WEAK_PASSWORD", "Password is too weak.");
    }

    await Promise.all([
      this.consumeRateLimit("register-ip", ipAddress, "", 8, 15 * 60),
      this.consumeRateLimit("register-account", "", email, 4, 60 * 60),
    ]);

    const nonceHash = this.fingerprint(
      `auth-register-nonce:${input.clientNonce}`,
    );
    const requestHash = this.fingerprint(
      JSON.stringify([
        "auth-register-v1",
        organizationSlug ?? "",
        email,
        displayName,
        input.password,
      ]),
    );
    await this.prisma.authRequest.deleteMany({
      where: { scope: REGISTRATION_SCOPE, expiresAt: { lte: new Date() } },
    });

    const replayed = await this.replayedUser(nonceHash, requestHash, input.password);
    if (replayed) {
      if (await this.isBootstrappedOwner(replayed)) {
        return this.ownerSession(replayed, true);
      }
      this.assertInvited(replayed);
      return this.registrationResponse(replayed, ipAddress, true);
    }

    const ownerBootstrap = this.resolveOwnerBootstrap(email, input.password);
    if (ownerBootstrap) {
      try {
        const owner = await this.createBootstrappedOwner(
          input,
          ownerBootstrap,
          nonceHash,
          requestHash,
        );
        if (owner) return this.ownerSession(owner, false);
        const concurrent = await this.replayedUser(
          nonceHash,
          requestHash,
          input.password,
        );
        if (concurrent && (await this.isBootstrappedOwner(concurrent))) {
          return this.ownerSession(concurrent, true);
        }
      } catch (error) {
        if (!this.isUniqueViolation(error)) throw error;
        const concurrent = await this.replayedUser(
          nonceHash,
          requestHash,
          input.password,
        );
        if (concurrent && (await this.isBootstrappedOwner(concurrent))) {
          return this.ownerSession(concurrent, true);
        }
        throw error;
      }
    }

    this.mail.assertConfigured();
    const tenant = await this.resolveRegistrationTenant(organizationSlug);
    const existing = await this.prisma.user.findUnique({
      where: { tenantId_email: { tenantId: tenant.id, email } },
    });
    if (existing) {
      await this.assertMatchingInvitedUser(existing, input.password);
      try {
        await this.prisma.authRequest.create({
          data: {
            scope: REGISTRATION_SCOPE,
            nonceHash,
            requestHash,
            tenantId: tenant.id,
            resultUserId: existing.id,
            expiresAt: new Date(Date.now() + AUTH_REQUEST_RETENTION_MS),
          },
        });
      } catch (error) {
        if (!this.isUniqueViolation(error)) throw error;
        const concurrent = await this.replayedUser(
          nonceHash,
          requestHash,
          input.password,
        );
        if (!concurrent) throw error;
        this.assertInvited(concurrent);
        return this.registrationResponse(concurrent, ipAddress, true);
      }
      return this.registrationResponse(existing, ipAddress, true);
    }

    try {
      await this.prisma.authRequest.create({
        data: {
          scope: REGISTRATION_SCOPE,
          nonceHash,
          requestHash,
          tenantId: tenant.id,
          expiresAt: new Date(Date.now() + AUTH_REQUEST_RETENTION_MS),
        },
      });
    } catch (error) {
      if (!this.isUniqueViolation(error)) throw error;
      const concurrent = await this.replayedUser(
        nonceHash,
        requestHash,
        input.password,
      );
      if (!concurrent) throw error;
      this.assertInvited(concurrent);
      return this.registrationResponse(concurrent, ipAddress, true);
    }

    let user: User;
    try {
      const passwordHash = await argon2.hash(input.password);
      user = await this.prisma.$transaction(async (transaction) => {
        const created = await transaction.user.create({
          data: {
            tenantId: tenant.id,
            email,
            displayName,
            passwordHash,
            status: "INVITED",
          },
        });
        await transaction.authRequest.update({
          where: {
            scope_nonceHash: { scope: REGISTRATION_SCOPE, nonceHash },
          },
          data: { resultUserId: created.id },
        });
        await transaction.auditLog.create({
          data: {
            tenantId: tenant.id,
            actorId: created.id,
            action: "auth.local.verification_requested",
            resourceType: "user",
            resourceId: created.id,
            metadata: {
              method: "local",
              emailVerificationRequired: true,
              ownerBootstrap: false,
            },
          },
        });
        return created;
      });
    } catch (error) {
      await this.prisma.authRequest.deleteMany({
        where: {
          scope: REGISTRATION_SCOPE,
          nonceHash,
          resultUserId: null,
        },
      });
      if (this.isUniqueViolation(error)) {
        throw this.error(409, "ACCOUNT_EXISTS", "Account already exists.");
      }
      throw error;
    }

    return this.registrationResponse(user, ipAddress, false);
  }

  async verifyEmail(
    input: VerifyEmailDto,
    ipAddress: string,
  ): Promise<AuthSessionResponse> {
    await this.consumeRateLimit("verify-code-ip", ipAddress, "", 30, 15 * 60);
    const challengeHash = createHash("sha256")
      .update(input.challenge, "utf8")
      .digest("hex");
    const codeHash = this.fingerprint(
      `verify-email:${challengeHash}:${input.code}`,
    );
    const user = await this.prisma.$transaction(async (transaction) => {
      const rows = await transaction.$queryRaw<LockedVerification[]>`
        SELECT "challengeHash", "tenantId", "userId", "passwordHash",
          "codeHash", "expiresAt", "attempts", "consumedAt"
        FROM "EmailVerification"
        WHERE "challengeHash" = ${challengeHash}
        FOR UPDATE
      `;
      const now = new Date();
      const verification = rows[0];
      if (
        !verification ||
        verification.consumedAt !== null ||
        verification.expiresAt <= now ||
        verification.attempts >= 5
      ) {
        return null;
      }

      await transaction.emailVerification.update({
        where: { challengeHash },
        data: { attempts: { increment: 1 } },
      });
      const matches =
        timingSafeEqual(
          Buffer.from(verification.codeHash, "utf8"),
          Buffer.from(codeHash, "utf8"),
        );
      if (!matches) return null;

      const candidate = await transaction.user.findUnique({
        where: {
          tenantId_id: {
            tenantId: verification.tenantId,
            id: verification.userId,
          },
        },
        include: { tenant: true },
      });
      if (
        !candidate ||
        candidate.status !== "INVITED" ||
        candidate.tenant.status !== "ACTIVE" ||
        candidate.passwordHash !== verification.passwordHash
      ) {
        return null;
      }

      const activated = await transaction.user.updateMany({
        where: {
          tenantId: candidate.tenantId,
          id: candidate.id,
          status: "INVITED",
          passwordHash: verification.passwordHash,
        },
        data: { status: "ACTIVE" },
      });
      if (activated.count !== 1) return null;
      await transaction.emailVerification.update({
        where: { challengeHash },
        data: { consumedAt: now },
      });
      await transaction.auditLog.create({
        data: {
          tenantId: candidate.tenantId,
          actorId: candidate.id,
          action: "auth.local.email_verified",
          resourceType: "user",
          resourceId: candidate.id,
          metadata: { method: "email-code" },
        },
      });
      return { ...candidate, status: "ACTIVE" as const, tenant: undefined };
    });

    if (!user) {
      throw this.error(
        400,
        "INVALID_VERIFICATION_CODE",
        "Verification code is invalid, expired, or already used.",
      );
    }
    return this.auth.createSession(user);
  }

  private resolveOwnerBootstrap(
    email: string,
    password: string,
  ): { id: string; name: string } | null {
    const configuredEmail =
      this.config.get<string>("DCHAT_BOOTSTRAP_OWNER_EMAIL")?.trim().toLowerCase() ?? "";
    const configuredPassword =
      this.config.get<string>("DCHAT_BOOTSTRAP_OWNER_PASSWORD") ?? "";
    if (!configuredEmail || !configuredPassword) return null;

    const passwordMatches = timingSafeEqual(
      createHash("sha256").update(configuredPassword, "utf8").digest(),
      createHash("sha256").update(password, "utf8").digest(),
    );
    if (configuredEmail !== email || !passwordMatches) return null;

    const configuredTenantId = this.config
      .get<string>("DCHAT_REGISTRATION_TENANT_ID")
      ?.trim();
    if (
      configuredTenantId &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        configuredTenantId,
      )
    ) {
      throw this.registrationUnavailable();
    }
    return {
      id: configuredTenantId || randomUUID(),
      name:
        this.config.get<string>("DCHAT_BOOTSTRAP_TENANT_NAME")?.trim().slice(0, 120) ||
        "DChat",
    };
  }

  private async createBootstrappedOwner(
    input: RegisterDto,
    owner: { id: string; name: string },
    nonceHash: string,
    requestHash: string,
  ): Promise<User | null> {
    const passwordHash = await argon2.hash(input.password);
    return this.prisma.$transaction(async (transaction) => {
      // Only bootstrap requests use this lock; it prevents concurrent first owners.
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(18347, 1)`;
      if ((await transaction.tenant.count()) !== 0) return null;

      const tenant = await transaction.tenant.create({
        data: {
          id: owner.id,
          slug: owner.id.toLowerCase(),
          name: owner.name,
          status: "ACTIVE",
        },
      });
      const user = await transaction.user.create({
        data: {
          tenantId: tenant.id,
          email: input.email.trim().toLowerCase(),
          displayName: input.displayName.trim(),
          passwordHash,
          roles: ["OWNER"],
          status: "ACTIVE",
          lastSeenAt: new Date(),
        },
      });
      await transaction.authRequest.create({
        data: {
          scope: REGISTRATION_SCOPE,
          nonceHash,
          requestHash,
          tenantId: tenant.id,
          resultUserId: user.id,
          expiresAt: new Date(Date.now() + AUTH_REQUEST_RETENTION_MS),
        },
      });
      await transaction.auditLog.create({
        data: {
          tenantId: tenant.id,
          actorId: user.id,
          action: "auth.local.owner_bootstrap",
          resourceType: "user",
          resourceId: user.id,
          metadata: {
            method: "local",
            emailVerificationRequired: false,
            ownerBootstrap: true,
          },
        },
      });
      return user;
    });
  }

  private async ownerSession(
    user: User,
    deduplicated: boolean,
  ): Promise<AuthSessionResponse & { deduplicated: boolean }> {
    return { ...(await this.auth.createSession(user)), deduplicated };
  }

  private async isBootstrappedOwner(user: User): Promise<boolean> {
    if (user.status !== "ACTIVE" || !user.roles.includes("OWNER")) return false;
    return Boolean(
      await this.prisma.auditLog.findFirst({
        where: {
          tenantId: user.tenantId,
          actorId: user.id,
          action: "auth.local.owner_bootstrap",
          resourceType: "user",
          resourceId: user.id,
        },
        select: { id: true },
      }),
    );
  }

  private async registrationResponse(
    user: User,
    ipAddress: string,
    deduplicated: boolean,
  ): Promise<RegistrationResponse> {
    const verification = await this.issueVerification(user, ipAddress);
    return { verification, deduplicated };
  }

  private async issueVerification(user: User, ipAddress: string) {
    this.mail.assertConfigured();
    this.assertInvited(user);
    const passwordHash = user.passwordHash;
    if (!passwordHash) throw this.registrationUnavailable();
    await Promise.all([
      this.consumeRateLimit("verify-send-email", "", user.id, 1, 60),
      this.consumeRateLimit("verify-send-ip", ipAddress, "", 12, 60 * 60),
    ]);

    const challenge = randomBytes(32).toString("base64url");
    const challengeHash = createHash("sha256")
      .update(challenge, "utf8")
      .digest("hex");
    const code = randomInt(0, 100_000_000).toString().padStart(8, "0");
    const codeHash = this.fingerprint(
      `verify-email:${challengeHash}:${code}`,
    );
    const expiresAt = new Date(Date.now() + VERIFICATION_TTL_MS);
    await this.prisma.$transaction(async (transaction) => {
      await transaction.emailVerification.deleteMany({
        where: {
          OR: [
            { tenantId: user.tenantId, userId: user.id },
            { expiresAt: { lte: new Date() } },
          ],
        },
      });
      await transaction.emailVerification.create({
        data: {
          challengeHash,
          tenantId: user.tenantId,
          userId: user.id,
          passwordHash,
          codeHash,
          expiresAt,
        },
      });
    });

    try {
      await this.mail.sendCode(user.email, code, challengeHash);
    } catch (error) {
      await this.prisma.emailVerification.deleteMany({
        where: { challengeHash },
      });
      throw error;
    }
    return {
      challenge,
      email: user.email,
      expiresAt: expiresAt.toISOString(),
      resendAfterSeconds: 60,
    };
  }

  private async replayedUser(
    nonceHash: string,
    requestHash: string,
    password: string,
  ): Promise<User | null> {
    const stored = await this.prisma.authRequest.findUnique({
      where: {
        scope_nonceHash: { scope: REGISTRATION_SCOPE, nonceHash },
      },
    });
    if (!stored) return null;
    if (stored.requestHash !== requestHash) {
      throw this.error(
        409,
        "IDEMPOTENCY_KEY_REUSED",
        "clientNonce was used with a different payload.",
      );
    }
    if (!stored.resultUserId) {
      throw this.error(
        409,
        "REGISTRATION_IN_PROGRESS",
        "Registration has not completed.",
      );
    }
    const user = await this.prisma.user.findUnique({
      where: {
        tenantId_id: { tenantId: stored.tenantId, id: stored.resultUserId },
      },
    });
    if (!user) {
      throw this.error(
        409,
        "IDEMPOTENCY_RESULT_UNAVAILABLE",
        "Registration result is unavailable.",
      );
    }
    await this.assertMatchingPassword(user, password);
    return user;
  }

  private async assertMatchingInvitedUser(user: User, password: string) {
    this.assertInvited(user);
    await this.assertMatchingPassword(user, password);
  }

  private async assertMatchingPassword(user: User, password: string) {
    if (!user.passwordHash || !(await argon2.verify(user.passwordHash, password))) {
      throw this.error(
        409,
        "IDEMPOTENCY_RESULT_UNAVAILABLE",
        "Registration cannot be replayed.",
      );
    }
  }

  private assertInvited(user: User): void {
    if (user.status !== "INVITED") {
      throw this.error(409, "ACCOUNT_EXISTS", "Account already exists.");
    }
  }

  async resolveRegistrationTenant(organizationSlug?: string) {
    const administratorOwned = {
      status: "ACTIVE" as const,
      users: {
        some: {
          status: "ACTIVE" as const,
          roles: { hasSome: ["OWNER" as const, "ADMIN" as const] },
        },
      },
    };
    if (organizationSlug) {
      const tenant = await this.prisma.tenant.findFirst({
        where: { ...administratorOwned, slug: organizationSlug },
      });
      if (tenant) return tenant;
      throw this.registrationUnavailable();
    }

    const configured = this.config
      .get<string>("DCHAT_REGISTRATION_TENANT_ID")
      ?.trim();
    if (configured) {
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          configured,
        )
      ) {
        throw this.registrationUnavailable();
      }
      const tenant = await this.prisma.tenant.findFirst({
        where: { ...administratorOwned, id: configured },
      });
      if (tenant) return tenant;
      throw this.registrationUnavailable();
    }

    const tenants = await this.prisma.tenant.findMany({
      where: administratorOwned,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 2,
    });
    if (tenants.length !== 1) throw this.registrationUnavailable();
    return tenants[0]!;
  }

  private registrationUnavailable(): HttpException {
    return this.error(
      503,
      "REGISTRATION_WORKSPACE_NOT_CONFIGURED",
      "Registration workspace is not configured.",
    );
  }

  private async consumeRateLimit(
    action: string,
    ipAddress: string,
    discriminator: string,
    limit: number,
    windowSeconds: number,
  ): Promise<void> {
    const bucket = this.fingerprint(
      ["auth-rate-v1", action, ipAddress || "all-addresses", discriminator].join(
        ":",
      ),
    );
    const result = await this.redis.consumeFixedWindow(
      `dchat:auth:rate:${bucket}`,
      limit,
      windowSeconds,
    );
    if (!result.allowed) {
      throw this.error(
        429,
        "AUTH_RATE_LIMITED",
        "Too many authentication attempts.",
        { retryAfterSeconds: result.retryAfterSeconds },
      );
    }
  }

  private fingerprint(value: string): string {
    return createHmac(
      "sha256",
      this.config.getOrThrow<string>("DCHAT_AUTH_SECRET"),
    )
      .update(value, "utf8")
      .digest("hex");
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    );
  }

  private error(
    status: number,
    code: string,
    message: string,
    details: Record<string, unknown> = {},
  ): HttpException {
    return new HttpException({ code, message, ...details }, status);
  }
}
