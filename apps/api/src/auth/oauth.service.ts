import {
  ConflictException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";
import { createHmac, timingSafeEqual } from "node:crypto";

import { PrismaService } from "../database/prisma.service";
import { AuthService } from "./auth.service";
import { RegistrationService } from "./registration.service";
import {
  admission,
  createGoogleFlow,
  createGitHubFlow,
  githubConfig,
  digest,
  exchangeGoogle,
  googleConfig,
  openVerifier,
} from "./google-protocol";

import { exchangeGitHub } from "./github-protocol";

type Profile = Awaited<ReturnType<typeof exchangeGoogle>>;
type Provider = "github" | "google";

function audit(provider: Provider, tenantId: string, requestId: string, event: string, actorId?: string) {
  return {
    tenantId,
    actorId,
    action: "auth.oauth." + provider + "." + event,
    resourceType: "user",
    resourceId: actorId,
    metadata: { provider, requestId },
  };
}

@Injectable()
export class OAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registration: RegistrationService,
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  async handle(provider: Provider, operation: string, body: Record<string, unknown>, proof: unknown, requestId: string) {
    const secret = this.config.getOrThrow<string>("DCHAT_AUTH_SECRET");
    if (!body || Buffer.byteLength(JSON.stringify(body)) > 8192) throw new ForbiddenException();
    const expected = createHmac("sha256", secret)
      .update(provider + ":" + operation + ":" + JSON.stringify(body))
      .digest();
    if (
      typeof proof !== "string" ||
      !/^[a-f0-9]{64}$/.test(proof) ||
      !timingSafeEqual(expected, Buffer.from(proof, "hex"))
    )
      throw new ForbiddenException();
    const settings = provider === "github" ? githubConfig(process.env) : googleConfig(process.env);
    const available = !!settings && settings.callback === body.callback;
    if (operation === "availability") return { available };
    if (!settings || !available) throw new ServiceUnavailableException();
    if (operation === "start") {
      const slug = body.organizationSlug;
      if (slug !== undefined && (typeof slug !== "string" || !/^[\w-]{1,64}$/.test(slug)))
        throw new ForbiddenException();
      const tenant = await this.registration.resolveRegistrationTenant(slug);
      const createFlow = provider === "github" ? createGitHubFlow : createGoogleFlow;
      const { row, ...start } = createFlow(settings, secret, tenant.id, body.returnTo);
      await this.prisma.$transaction([
        this.prisma.oAuthFlow.deleteMany({ where: { expiresAt: { lte: new Date() } } }),
        this.prisma.oAuthFlow.create({ data: row }),
      ]);
      return start;
    }
    const { state, binding, code } = body;
    if (
      operation !== "callback" ||
      typeof state !== "string" ||
      typeof binding !== "string" ||
      !/^[\w-]{43}$/.test(state) ||
      !/^[\w-]{43}$/.test(binding)
    )
      throw new ForbiddenException();
    const flow = await this.prisma.oAuthFlow.findUnique({ where: { stateHash: digest(state) } });
    if (!flow) throw new ForbiddenException();
    try {
      // Only the winner of this delete may contact the provider.
      const consumed = await this.prisma.oAuthFlow.deleteMany({
        where: {
          stateHash: flow.stateHash,
          bindingHash: digest(binding),
          provider,
          callback: settings.callback,
          expiresAt: { gt: new Date() },
        },
      });
      if (consumed.count !== 1 || body.error !== undefined || typeof code !== "string" || !/^[\x21-\x7e]{1,2048}$/.test(code)) {
        throw new ForbiddenException();
      }
      const verifier = openVerifier(flow, secret);
      const profile = provider === "github"
        ? await exchangeGitHub(settings, code, verifier)
        : await exchangeGoogle(settings, code, verifier, flow.nonceHash);
      const result = await this.prisma.$transaction(
        (tx) => this.admit(tx, provider, flow.tenantId, profile, settings.policy === "required", requestId),
        { timeout: 15_000 },
      );
      return { ...result, returnTo: flow.returnTo };
    } catch (error) {
      await this.prisma.auditLog.create({ data: audit(provider, flow.tenantId, requestId, "denied") });
      if (
        error instanceof ConflictException ||
        (error instanceof Error && "code" in error && error.code === "P2002")
      ) {
        throw new ConflictException("OAuth account conflict");
      }
      throw new ForbiddenException("OAuth sign-in unavailable");
    }
  }

  private async admit(
    tx: Prisma.TransactionClient,
    provider: Provider,
    tenantId: string,
    profile: Profile,
    required: boolean,
    requestId: string,
  ) {
    // Serialize concurrent linking without holding locks during network I/O.
    for (const key of [provider + ":" + profile.sub, "email:" + profile.email]) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`;
    }
    const active = await tx.$queryRaw<
      Array<{ id: string }>
    >`SELECT id FROM "Tenant" WHERE id=${tenantId}::uuid AND status='ACTIVE' FOR SHARE`;
    if (!active.length) throw new ForbiddenException();
    const identity = await tx.authIdentity.findUnique({
      where: { provider_subject: { provider, subject: profile.sub } },
    });
    if (identity && identity.tenantId !== tenantId) throw new ConflictException();
    let user;
    if (identity) {
      if (provider === "github" && await tx.user.findFirst({
        where: { email: { equals: profile.email, mode: "insensitive" }, id: { not: identity.userId } },
        select: { id: true },
      })) throw new ConflictException();
      // Serialize the pending/active decision with administrative approval.
      await tx.$queryRaw`SELECT id FROM "User" WHERE "tenantId" = ${tenantId}::uuid
        AND id = ${identity.userId}::uuid FOR UPDATE`;
      user = await tx.user.findUniqueOrThrow({
        where: { tenantId_id: { tenantId, id: identity.userId } },
      });
      if (user.status === "INVITED" && !identity.activatedAt) {
        await tx.auditLog.create({ data: audit(provider, tenantId, requestId, "access_requested", user.id) });
        return { pending: true };
      }
      if (user.status !== "ACTIVE") throw new ForbiddenException();
      if (!identity.activatedAt) {
        await tx.authIdentity.update({
          where: { provider_subject: { provider, subject: profile.sub } },
          data: { activatedAt: new Date() },
        });
        await tx.auditLog.create({ data: audit(provider, tenantId, requestId, "access_activated", user.id) });
      }
    } else {
      const matches = await tx.user.findMany({
        where: { email: { equals: profile.email, mode: "insensitive" } },
        take: 2,
      });
      const existing = matches[0];
      const decision = admission(tenantId, matches, required);
      if (decision === "conflict" || (existing && existing.email.toLowerCase() !== profile.email))
        throw new ConflictException();
      if (decision === "denied") throw new ForbiddenException();
      if (
        existing &&
        (await tx.authIdentity.findFirst({ where: { tenantId, userId: existing.id, provider } }))
      ) {
        throw new ConflictException();
      }
      user =
        existing ??
        (await tx.user.create({
          data: {
            tenantId,
            email: profile.email,
            displayName: profile.displayName,
            status: decision === "pending" ? "INVITED" : "ACTIVE",
          },
        }));
      const pending = user.status === "INVITED";
      await tx.authIdentity.create({
        data: {
          tenantId,
          userId: user.id,
          provider,
          subject: profile.sub,
          activatedAt: pending ? null : new Date(),
        },
      });
      await tx.auditLog.create({
        data: audit(
          provider,
          tenantId,
          requestId,
          existing ? "link" : pending ? "access_requested" : "registered",
          user.id,
        ),
      });
      if (pending) return { pending: true };
    }
    await tx.auditLog.create({ data: audit(provider, tenantId, requestId, "login", user.id) });
    return this.auth.createSession(user, undefined, tx);
  }
}
