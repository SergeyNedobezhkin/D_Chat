import type {
  AccessTokenClaims,
  AuthSessionResponse,
  ProfileView,
  SessionTokens,
  SessionUser,
  UserRole,
} from "@d-chat/contracts";
import {
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import type { Prisma, User } from "@prisma/client";
import * as argon2 from "argon2";
import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { AuthPrincipal } from "../common/auth-principal";
import { PrismaService } from "../database/prisma.service";
import type { LoginDto } from "./dto/login.dto";
import { parseProfile, profileView } from "./dto/update-profile.dto";

interface IssuedRefreshToken {
  raw: string;
  hash: string;
  expiresAt: Date;
}

@Injectable()
export class AuthService {
  private readonly accessTtlSeconds: number;
  private readonly refreshTtlDays: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {
    this.accessTtlSeconds =
      config.getOrThrow<number>("JWT_ACCESS_TTL_SECONDS");
    this.refreshTtlDays = config.getOrThrow<number>("REFRESH_TOKEN_TTL_DAYS");
  }

  async login(input: LoginDto): Promise<AuthSessionResponse> {
    const user = await this.prisma.user.findFirst({
      where: {
        email: input.email.trim().toLowerCase(),
        status: "ACTIVE",
        tenant: {
          slug: input.organizationSlug.trim().toLowerCase(),
          status: "ACTIVE",
        },
      },
    });

    if (!user?.passwordHash || !(await argon2.verify(user.passwordHash, input.password))) {
      throw new UnauthorizedException("Invalid credentials");
    }

    return this.createSession(user, input.deviceName);
  }

  async createSession(
    user: User,
    deviceName?: string,
    db?: Prisma.TransactionClient,
  ): Promise<AuthSessionResponse> {
    // A login that verified the old password must not create a family after reset.
    if (!db) return this.prisma.$transaction(tx => this.createSession(user, deviceName, tx), { timeout: 15_000 });
    const active = await db.$queryRaw<{ id: string }[]>`
      SELECT u.id FROM "User" u JOIN "Tenant" t ON t.id = u."tenantId"
      WHERE u.id = ${user.id}::uuid AND t.id = ${user.tenantId}::uuid
        AND u."tokenVersion" = ${user.tokenVersion} AND u.status = 'ACTIVE' AND t.status = 'ACTIVE'
      FOR UPDATE OF u FOR SHARE OF t`;
    if (!active.length) throw new UnauthorizedException("Session unavailable");
    const familyId = randomUUID();
    const refresh = this.newRefreshToken();
    await db.refreshToken.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        familyId,
        tokenHash: refresh.hash,
        deviceName: deviceName?.trim(),
        expiresAt: refresh.expiresAt,
        familyExpiresAt: refresh.expiresAt,
      },
    });

    return this.response(
      user,
      await this.createTokens(user, familyId, refresh),
    );
  }

  async refresh(rawToken: string): Promise<AuthSessionResponse> {
    const tokenHash = this.hashRefreshToken(rawToken);
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: true, tenant: true },
    });

    if (!stored) {
      throw new UnauthorizedException("Invalid refresh token");
    }

    const now = new Date();
    const isReuse = stored.revokedAt !== null || stored.replacedById !== null;
    if (isReuse) {
      await this.revokeCompromisedFamily(
        stored.familyId,
        stored.userId,
        stored.tenantId,
      );
      throw new UnauthorizedException("Refresh token reuse detected");
    }
    if (
      stored.expiresAt <= now ||
      stored.familyExpiresAt <= now ||
      stored.user.status !== "ACTIVE" ||
      stored.tenant.status !== "ACTIVE"
    ) {
      await this.prisma.refreshToken.updateMany({
        where: { familyId: stored.familyId, revokedAt: null },
        data: { revokedAt: now },
      });
      throw new UnauthorizedException("Refresh session expired");
    }

    const replacement = this.newRefreshToken(stored.familyExpiresAt);
    const replacementId = randomUUID();
    const accessToken = await this.signAccessToken(
      stored.user,
      stored.familyId,
    );

    const rotated = await this.prisma.$transaction(async (transaction) => {
      // Serialize rotation with revoke-all before claiming a refresh row.
      const current = await transaction.$queryRaw<{ id: string }[]>`
        SELECT u.id FROM "User" u JOIN "Tenant" t ON t.id = u."tenantId"
        WHERE u.id = ${stored.userId}::uuid AND t.id = ${stored.tenantId}::uuid
          AND u."tokenVersion" = ${stored.user.tokenVersion}
          AND u.status = 'ACTIVE' AND t.status = 'ACTIVE'
        FOR UPDATE OF u FOR SHARE OF t
      `;
      if (!current.length) throw new UnauthorizedException("Session unavailable");
      const claimed = await transaction.refreshToken.updateMany({
        where: {
          id: stored.id,
          revokedAt: null,
          replacedById: null,
          expiresAt: { gt: now },
        },
        data: {
          revokedAt: now,
          lastUsedAt: now,
        },
      });
      if (claimed.count !== 1) {
        return false;
      }

      await transaction.refreshToken.create({
        data: {
          id: replacementId,
          tenantId: stored.tenantId,
          userId: stored.userId,
          familyId: stored.familyId,
          tokenHash: replacement.hash,
          deviceName: stored.deviceName,
          expiresAt: replacement.expiresAt,
          familyExpiresAt: stored.familyExpiresAt,
        },
      });
      await transaction.refreshToken.update({
        where: { id: stored.id },
        data: { replacedById: replacementId },
      });
      return true;
    }, { timeout: 15_000 });

    if (!rotated) {
      await this.revokeCompromisedFamily(
        stored.familyId,
        stored.userId,
        stored.tenantId,
      );
      throw new UnauthorizedException("Refresh token reuse detected");
    }

    return this.response(stored.user, {
      accessToken,
      refreshToken: replacement.raw,
      accessTokenExpiresInSeconds: this.accessTtlSeconds,
      refreshTokenExpiresAt: replacement.expiresAt.toISOString(),
    });
  }

  async me(principal: AuthPrincipal): Promise<SessionUser> {
    const user = await this.prisma.user.findFirst({
      where: {
        id: principal.userId,
        tenantId: principal.tenantId,
        status: "ACTIVE",
        tenant: { status: "ACTIVE" },
      },
    });
    if (!user) {
      throw new UnauthorizedException("Session has been revoked");
    }
    return {
      id: user.id,
      tenantId: user.tenantId,
      email: user.email,
      displayName: user.displayName,
      roles: user.roles as UserRole[],
    };
  }

  async getProfile(principal: AuthPrincipal): Promise<ProfileView> {
    const user = await this.prisma.user.findFirst({
      where: {
        id: principal.userId,
        tenantId: principal.tenantId,
        status: "ACTIVE",
        tenant: { status: "ACTIVE" },
      },
    });
    if (!user) {
      throw new UnauthorizedException("Session has been revoked");
    }
    return profileView(user);
  }

  async updateProfile(
    principal: AuthPrincipal,
    input: unknown,
    requestId: string,
  ): Promise<ProfileView> {
    const { tenantId, userId: id } = principal;
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT u.id FROM "User" u JOIN "Tenant" t ON t.id = u."tenantId"
        WHERE t.id = ${tenantId}::uuid AND u.id = ${id}::uuid FOR UPDATE OF u FOR SHARE OF t`;
      const user = await tx.user.findFirst({
        where: { tenantId, id, status: "ACTIVE", tenant: { status: "ACTIVE" } },
      });
      if (!user) throw new UnauthorizedException("Session has been revoked");
      const now = Date.now();
      const patch = parseProfile(input, now);
      const current = profileView(user, now);
      const changedFields = (Object.keys(patch) as (keyof typeof patch)[])
        .filter(key => current[key] !== patch[key]);
      if (!changedFields.length) return current;

      // Never revive expired siblings when setting a fresh status or only its deadline.
      if (user.statusExpiresAt && !current.statusExpiresAt &&
          changedFields.some(key => key.startsWith("status"))) {
        patch.statusEmoji ??= null;
        patch.statusText ??= null;
        patch.statusExpiresAt ??= null;
      }
      const updated = await tx.user.update({
        where: { tenantId_id: { tenantId, id } }, data: patch,
      });
      await tx.auditLog.create({ data: {
        tenantId, actorId: id, action: "profile.updated", resourceType: "user", resourceId: id,
        metadata: { changedFields, requestId },
      } });
      return profileView(updated);
    });
  }

  async logout(principal: AuthPrincipal, rawToken: string): Promise<void> {
    const family = {
      tenantId: principal.tenantId,
      userId: principal.userId,
      familyId: principal.sessionId,
    };
    await this.prisma.$transaction(async tx => {
      // Serialize with rotation of this exact token, then include its successor.
      const revokedAt = new Date();
      const matched = await tx.refreshToken.updateMany({
        where: { ...family, tokenHash: this.hashRefreshToken(rawToken) },
        data: { revokedAt },
      });
      if (!matched.count) throw new UnauthorizedException("Invalid logout session");
      await tx.refreshToken.updateMany({
        where: { ...family, revokedAt: null },
        data: { revokedAt },
      });
    });
  }

  async revokeAll(principal: AuthPrincipal): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: principal.userId },
        data: { tokenVersion: { increment: 1 } },
      }),
      this.prisma.refreshToken.updateMany({
        where: {
          tenantId: principal.tenantId,
          userId: principal.userId,
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      }),
    ]);
  }

  private async createTokens(
    user: User,
    familyId: string,
    refresh: IssuedRefreshToken,
  ): Promise<SessionTokens> {
    return {
      accessToken: await this.signAccessToken(user, familyId),
      refreshToken: refresh.raw,
      accessTokenExpiresInSeconds: this.accessTtlSeconds,
      refreshTokenExpiresAt: refresh.expiresAt.toISOString(),
    };
  }

  private async signAccessToken(
    user: User,
    familyId: string,
  ): Promise<string> {
    const payload: AccessTokenClaims = {
      sub: user.id,
      tid: user.tenantId,
      sid: familyId,
      ver: user.tokenVersion,
      roles: user.roles as UserRole[],
      type: "access",
    };
    return this.jwt.signAsync(payload, {
      issuer: this.config.getOrThrow<string>("JWT_ISSUER"),
      audience: this.config.getOrThrow<string>("JWT_AUDIENCE"),
      expiresIn: this.accessTtlSeconds,
      jwtid: randomUUID(),
      algorithm: "HS256",
    });
  }

  private newRefreshToken(familyExpiresAt?: Date): IssuedRefreshToken {
    const raw = randomBytes(48).toString("base64url");
    const proposedExpiry = new Date(
      Date.now() + this.refreshTtlDays * 24 * 60 * 60 * 1000,
    );
    const expiresAt =
      familyExpiresAt && familyExpiresAt < proposedExpiry
        ? familyExpiresAt
        : proposedExpiry;
    return {
      raw,
      hash: this.hashRefreshToken(raw),
      expiresAt,
    };
  }

  private hashRefreshToken(raw: string): string {
    return createHash("sha256").update(raw, "utf8").digest("hex");
  }

  private response(user: User, tokens: SessionTokens): AuthSessionResponse {
    const sessionUser: SessionUser = {
      id: user.id,
      tenantId: user.tenantId,
      email: user.email,
      displayName: user.displayName,
      roles: user.roles as UserRole[],
    };
    return { user: sessionUser, tokens };
  }

  private async revokeCompromisedFamily(
    familyId: string,
    userId: string,
    tenantId: string,
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { tokenVersion: { increment: 1 } },
      }),
      this.prisma.refreshToken.updateMany({
        where: { familyId, tenantId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
  }
}
