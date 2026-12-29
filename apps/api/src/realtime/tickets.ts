import {
  Controller,
  ForbiddenException,
  Headers,
  Injectable,
  Post,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { RedisService } from "../redis/redis.service";
import { PrismaService } from "../database/prisma.service";
import type { AuthPrincipal } from "../common/auth-principal";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { AtomicAudit } from "../common/decorators/atomic-audit.decorator";

export type Binding = Pick<
  AuthPrincipal,
  "userId" | "tenantId" | "sessionId"
> & { version: number; expiresAtMs: number; origin?: string };
function key(ticket: string) {
  return "rt:v1:" + createHash("sha256").update(ticket).digest("hex");
}

@Injectable()
export class Tickets {
  constructor(
    private redis: RedisService,
    private db: PrismaService,
    private config: ConfigService,
  ) {}
  async check(b: Omit<Binding, "version"> & { version?: number }) {
    if (
      !(b.expiresAtMs > Date.now()) ||
      !b.sessionId ||
      !b.tenantId ||
      !b.userId
    )
      throw new UnauthorizedException();
    const user = await this.db.user.findFirst({
      where: {
        tenantId: b.tenantId,
        id: b.userId,
        status: "ACTIVE",
        tenant: { status: "ACTIVE" },
        tokenVersion: b.version,
        refreshTokens: {
          some: {
            tenantId: b.tenantId,
            familyId: b.sessionId,
            revokedAt: null,
            expiresAt: { gt: new Date() },
            familyExpiresAt: { gt: new Date() },
          },
        },
      },
      select: { roles: true, tokenVersion: true },
    });
    if (!user || !user.roles.length || user.roles.includes("CUSTOMER"))
      throw new UnauthorizedException();
    return user;
  }
  async issue(p: AuthPrincipal, origin: string, auth: string, proof: string) {
    const expected = createHmac(
      "sha256",
      this.config.getOrThrow<string>("DCHAT_AUTH_SECRET"),
    )
      .update("realtime-v1|" + origin + "|" + auth)
      .digest();
    if (
      !this.config
        .getOrThrow<string>("APP_ORIGIN")
        .split(",")
        .some((s) => s.trim() === origin) ||
      !/^[a-f0-9]{64}$/.test(proof) ||
      !timingSafeEqual(expected, Buffer.from(proof, "hex")) ||
      p.roles.includes("CUSTOMER")
    )
      throw new ForbiddenException();
    const { userId, tenantId, sessionId } = p;
    const binding = {
      userId,
      tenantId,
      sessionId,
      origin,
      expiresAtMs: Date.now() + 15 * 60_000,
    };
    const user = await this.check(binding);
    const ticket = randomBytes(32).toString("base64url");
    await this.redis.setJson(
      key(ticket),
      { ...binding, version: user.tokenVersion },
      20,
    );
    return { ticket };
  }
  async consume(
    auth: Record<string, unknown>,
    origin?: string,
  ): Promise<Binding> {
    if (
      !origin ||
      typeof auth.ticket !== "string" ||
      !/^[-_a-zA-Z0-9]{43}$/.test(auth.ticket)
    )
      throw new UnauthorizedException();
    const raw = await this.redis.consume(key(auth.ticket));
    if (!raw) throw new UnauthorizedException();
    const b = JSON.parse(raw) as Binding;
    if (
      b.origin !== origin ||
      auth.userId !== b.userId ||
      auth.tenantId !== b.tenantId ||
      !Number.isInteger(b.version)
    )
      throw new UnauthorizedException();
    return b;
  }
}
@AtomicAudit()
@Controller("realtime")
export class TicketController {
  constructor(private tickets: Tickets) {}
  @Post("ticket")
  issue(
    @CurrentUser() principal: AuthPrincipal,
    @Headers("x-dchat-origin") origin: string,
    @Headers("authorization") auth: string,
    @Headers("x-dchat-proof") proof: string,
  ) {
    return this.tickets.issue(principal, origin, auth, proof);
  }
}
