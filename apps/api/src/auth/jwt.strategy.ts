import type { AccessTokenClaims, UserRole } from "@d-chat/contracts";
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";

import type { AuthPrincipal } from "../common/auth-principal";
import { PrismaService } from "../database/prisma.service";

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>("JWT_ACCESS_SECRET"),
      issuer: config.getOrThrow<string>("JWT_ISSUER"),
      audience: config.getOrThrow<string>("JWT_AUDIENCE"),
      algorithms: ["HS256"],
    });
  }

  async validate(payload: AccessTokenClaims): Promise<AuthPrincipal> {
    if (
      payload.type !== "access" ||
      !payload.sub ||
      !payload.tid ||
      !payload.sid
    ) {
      throw new UnauthorizedException("Invalid access token");
    }

    const user = await this.prisma.user.findFirst({
      where: {
        id: payload.sub,
        tenantId: payload.tid,
        status: "ACTIVE",
        tenant: { status: "ACTIVE" },
        refreshTokens: {
          some: {
            familyId: payload.sid, tenantId: payload.tid, revokedAt: null,
            expiresAt: { gt: new Date() }, familyExpiresAt: { gt: new Date() },
          },
        },
      },
      select: {
        id: true,
        tenantId: true,
        roles: true,
        tokenVersion: true,
      },
    });

    if (!user || !user.roles.length || (user.roles.includes("CUSTOMER") && user.roles.length !== 1) || user.tokenVersion !== payload.ver) {
      throw new UnauthorizedException("Session has been revoked");
    }

    return {
      userId: user.id,
      tenantId: user.tenantId,
      sessionId: payload.sid,
      roles: user.roles as UserRole[],
    };
  }
}
