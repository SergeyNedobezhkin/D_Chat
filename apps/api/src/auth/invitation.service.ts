import type {
  AcceptInvitationResponse,
  InvitationListItem,
  InvitationView,
  IssueInvitationResponse,
  ListInvitationsResponse,
  RevokeInvitationResponse,
} from "@d-chat/contracts";
import {
  BadRequestException,
  HttpException,
  Injectable,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Chat, Invitation, Prisma } from "@prisma/client";
import * as argon2 from "argon2";
import { createHash, createHmac, randomBytes } from "node:crypto";

import type { AuthPrincipal } from "../common/auth-principal";
import { PrismaService } from "../database/prisma.service";
import { RedisService } from "../redis/redis.service";
import { AuthService } from "./auth.service";
import type { AcceptInvitationDto } from "./dto/accept-invitation.dto";
import type { IssueInvitationDto } from "./dto/issue-invitation.dto";
import type { ListInvitationsQueryDto } from "./dto/list-invitations.dto";

const INVITATION_AUTH_SCOPE = "invitation.accept";
const AUTH_REQUEST_RETENTION_MS = 24 * 60 * 60 * 1000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function encodeInvitationCursor(invitation: Invitation): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      at: invitation.createdAt.toISOString(),
      id: invitation.id,
    }),
    "utf8",
  ).toString("base64url");
}

function decodeInvitationCursor(value: string): { at: Date; id: string } {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid encoding");
    const payload = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as { v?: number; at?: string; id?: string };
    const at = new Date(payload.at ?? "");
    if (
      payload.v !== 1 ||
      !UUID_PATTERN.test(payload.id ?? "") ||
      Number.isNaN(at.getTime())
    ) {
      throw new Error("invalid payload");
    }
    return { at, id: payload.id! };
  } catch {
    throw new BadRequestException({
      code: "INVALID_CURSOR",
      message: "Invalid or expired pagination cursor.",
    });
  }
}

@Injectable()
export class InvitationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
    private readonly auth: AuthService,
  ) {}

  async list(
    principal: AuthPrincipal,
    input: ListInvitationsQueryDto,
  ): Promise<ListInvitationsResponse> {
    await this.prisma.invitation.updateMany({
      where: {
        tenantId: principal.tenantId,
        status: "PENDING",
        expiresAt: { lte: new Date() },
      },
      data: { status: "EXPIRED" },
    });

    const conditions: Prisma.InvitationWhereInput[] = [
      { tenantId: principal.tenantId },
    ];
    if (input.status) conditions.push({ status: input.status });
    if (input.q) {
      conditions.push({
        OR: [
          { email: { contains: input.q, mode: "insensitive" } },
          { displayName: { contains: input.q, mode: "insensitive" } },
        ],
      });
    }
    if (input.cursor) {
      const cursor = decodeInvitationCursor(input.cursor);
      conditions.push({
        OR: [
          { createdAt: { lt: cursor.at } },
          { createdAt: cursor.at, id: { lt: cursor.id } },
        ],
      });
    }

    const rows = await this.prisma.invitation.findMany({
      where: { AND: conditions },
      include: { invitedBy: { select: { displayName: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map((invitation) => this.listItem(invitation)),
      nextCursor:
        rows.length > input.limit && last
          ? encodeInvitationCursor(last)
          : null,
    };
  }

  async revoke(
    principal: AuthPrincipal,
    invitationId: string,
  ): Promise<RevokeInvitationResponse> {
    const invitation = await this.prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`
        SELECT id FROM "Invitation"
        WHERE id = ${invitationId}::uuid AND "tenantId" = ${principal.tenantId}::uuid
        FOR UPDATE
      `;
      const current = await transaction.invitation.findFirst({
        where: { id: invitationId, tenantId: principal.tenantId },
      });
      if (!current) {
        throw this.error(404, "INVITATION_NOT_FOUND", "Invitation not found.");
      }
      if (current.status !== "PENDING") {
        throw this.error(
          409,
          "INVITATION_NOT_PENDING",
          "Only pending invitations can be revoked.",
        );
      }

      const revoked = await transaction.invitation.update({
        where: { id: current.id },
        data: { status: "REVOKED", revokedAt: new Date() },
        include: { invitedBy: { select: { displayName: true } } },
      });
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "invitation.revoke",
          resourceType: "invitation",
          resourceId: current.id,
          metadata: {},
        },
      });
      return revoked;
    });
    return { invitation: this.listItem(invitation) };
  }

  async issue(
    principal: AuthPrincipal,
    input: IssueInvitationDto,
  ): Promise<IssueInvitationResponse> {
    const email = input.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({
      where: { tenantId_email: { tenantId: principal.tenantId, email } },
      select: { status: true },
    });
    if (
      existing &&
      (existing.status === "SUSPENDED" || existing.status === "REVOKED")
    ) {
      throw this.error(
        409,
        "ACCOUNT_DISABLED",
        "A disabled account cannot be reactivated by an invitation.",
      );
    }

    const token = randomBytes(32).toString("base64url");
    const tokenHash = this.hashToken(token);
    const expiresAt = new Date(
      Date.now() + (input.expiresInHours ?? 72) * 60 * 60 * 1000,
    );
    const invitation = await this.prisma.$transaction(async (transaction) => {
      if (input.chatId) {
        const chat = await transaction.chat.findFirst({
          where: { id: input.chatId, tenantId: principal.tenantId },
          select: { type: true, scope: true },
        });
        this.assertInvitableChat(chat, 409);
      }
      await transaction.invitation.updateMany({
        where: {
          tenantId: principal.tenantId,
          email,
          chatId: input.chatId ?? null,
          status: "PENDING",
        },
        data: { status: "REVOKED", revokedAt: new Date() },
      });
      const created = await transaction.invitation.create({
        data: {
          tenantId: principal.tenantId,
          chatId: input.chatId,
          email,
          displayName: input.displayName?.trim(),
          tokenHash,
          invitedById: principal.userId,
          expiresAt,
        },
      });
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "invitation.issue",
          resourceType: "invitation",
          resourceId: created.id,
          metadata: {
            expiresAt: expiresAt.toISOString(),
            ...(input.chatId ? { chatId: input.chatId } : {}),
          },
        },
      });
      return created;
    });

    const inviteUrl = new URL(
      "/invite",
      this.config.getOrThrow<string>("APP_ORIGIN").split(",")[0]!.trim(),
    );
    inviteUrl.hash = new URLSearchParams({ token }).toString();
    return {
      invitation: {
        ...this.view(invitation),
        inviteUrl: inviteUrl.toString(),
      },
    };
  }

  async accept(
    input: AcceptInvitationDto,
    ipAddress: string,
    principal?: AuthPrincipal,
  ): Promise<AcceptInvitationResponse> {
    const mode = input.mode ?? "local";
    const displayName = mode === "local" ? input.displayName!.trim() : null;
    const password = mode === "local" ? input.password! : null;
    if (password !== null && password.trim().length < 12) {
      throw this.error(400, "WEAK_PASSWORD", "Password is too weak.");
    }
    if (mode === "existing" && !principal) {
      throw this.error(
        401,
        "AUTH_REQUIRED",
        "Sign in before accepting this invitation with an existing account.",
      );
    }

    const tokenHash = this.hashToken(input.token);
    await Promise.all([
      this.consumeRateLimit("invitation-accept-ip", ipAddress, "", 12),
      this.consumeRateLimit("invitation-accept-token", "", tokenHash, 8),
    ]);

    const nonceHash = this.fingerprint(
      `invitation-accept-nonce:${input.clientNonce}`,
    );
    const requestHash = this.fingerprint(
      JSON.stringify([
        "invitation-accept-v2",
        mode,
        tokenHash,
        displayName,
        password,
        mode === "existing" ? principal!.userId : null,
      ]),
    );
    await this.prisma.authRequest.deleteMany({
      where: { scope: INVITATION_AUTH_SCOPE, expiresAt: { lte: new Date() } },
    });

    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash },
      include: { tenant: true },
    });
    if (!invitation) {
      throw this.error(
        404,
        "INVITATION_NOT_FOUND",
        "Invitation is invalid or no longer available.",
      );
    }
    if (invitation.status === "PENDING" && invitation.expiresAt <= new Date()) {
      await this.prisma.invitation.updateMany({
        where: { id: invitation.id, status: "PENDING" },
        data: { status: "EXPIRED" },
      });
      throw this.error(410, "INVITATION_EXPIRED", "Invitation has expired.");
    }

    let result;
    try {
      result = await this.prisma.$transaction(
        async (transaction) => {
          await transaction.$executeRaw`
            SELECT pg_advisory_xact_lock(18348, hashtext(${nonceHash}))
          `;
          await transaction.$queryRaw`
            SELECT id FROM "Invitation" WHERE id = ${invitation.id}::uuid FOR UPDATE
          `;
          const current = await transaction.invitation.findUniqueOrThrow({
            where: { id: invitation.id },
            include: {
              tenant: true,
              chat: { select: { type: true, scope: true } },
            },
          });
          if (current.tenant.status !== "ACTIVE") {
            throw this.error(
              403,
              "TENANT_SUSPENDED",
              "This DChat workspace is not active.",
            );
          }
          if (current.chatId) {
            this.assertInvitableChat(current.chat, 410);
          }

          const existingRequest = await transaction.authRequest.findUnique({
            where: {
              scope_nonceHash: { scope: INVITATION_AUTH_SCOPE, nonceHash },
            },
          });
          if (existingRequest) {
            if (existingRequest.requestHash !== requestHash) {
              throw this.error(
                409,
                "IDEMPOTENCY_KEY_REUSED",
                "clientNonce was already used with a different invitation request.",
              );
            }
            if (
              !existingRequest.resultUserId ||
              current.status !== "ACCEPTED" ||
              current.acceptedById !== existingRequest.resultUserId
            ) {
              throw this.error(
                409,
                "IDEMPOTENCY_RESULT_UNAVAILABLE",
                "The completed invitation request cannot be replayed.",
              );
            }
            const user = await transaction.user.findFirst({
              where: {
                tenantId: current.tenantId,
                id: existingRequest.resultUserId,
                email: current.email,
                status: "ACTIVE",
              },
            });
            const replayAllowed =
              user &&
              (mode === "existing"
                ? principal?.userId === user.id &&
                  principal.tenantId === user.tenantId
                : password !== null && user.passwordHash !== null &&
                  (await argon2.verify(user.passwordHash, password)));
            if (!replayAllowed) {
              throw this.error(
                409,
                "IDEMPOTENCY_RESULT_UNAVAILABLE",
                "The completed invitation request cannot be replayed.",
              );
            }
            return {
              invitation: current,
              user,
              deduplicated: true,
              provisioned: mode === "local",
            };
          }

          if (current.status !== "PENDING") {
            throw this.error(
              409,
              "INVITATION_NOT_PENDING",
              "Invitation is no longer pending.",
            );
          }
          if (current.expiresAt <= new Date()) {
            throw this.error(
              410,
              "INVITATION_EXPIRED",
              "Invitation has expired.",
            );
          }
          const existingUser = await transaction.user.findUnique({
            where: {
              tenantId_email: {
                tenantId: current.tenantId,
                email: current.email,
              },
            },
          });
          if (
            existingUser &&
            (existingUser.status === "SUSPENDED" ||
              existingUser.status === "REVOKED")
          ) {
            throw this.error(
              409,
              "ACCOUNT_DISABLED",
              "A disabled account cannot be reactivated by an invitation.",
            );
          }
          if (
            existingUser &&
            (mode !== "existing" ||
              principal?.userId !== existingUser.id ||
              principal.tenantId !== current.tenantId)
          ) {
            throw this.error(
              409,
              "INVITATION_ACCOUNT_EXISTS",
              "An account with this email already exists. Sign in without changing the existing account.",
            );
          }
          if (!existingUser && mode === "existing") {
            throw this.error(
              409,
              "INVITATION_ACCOUNT_MISMATCH",
              "The signed-in account does not match this invitation.",
            );
          }

          const user =
            existingUser ??
            (await transaction.user.create({
              data: {
                tenantId: current.tenantId,
                email: current.email,
                displayName: displayName!,
                passwordHash: await argon2.hash(password!),
                roles: ["EMPLOYEE"],
                status: "ACTIVE",
                lastSeenAt: new Date(),
              },
            }));
          if (current.chatId) {
            await transaction.chatMember.upsert({
              where: {
                tenantId_chatId_userId: {
                  tenantId: current.tenantId,
                  chatId: current.chatId,
                  userId: user.id,
                },
              },
              create: {
                tenantId: current.tenantId,
                chatId: current.chatId,
                userId: user.id,
                role: "MEMBER",
                canPost: current.chat?.type !== "CHANNEL",
              },
              update: {},
            });
          }
          const acceptedAt = new Date();
          const accepted = await transaction.invitation.update({
            where: { id: current.id },
            data: {
              status: "ACCEPTED",
              acceptedById: user.id,
              acceptedAt,
            },
          });
          await transaction.authRequest.create({
            data: {
              scope: INVITATION_AUTH_SCOPE,
              nonceHash,
              requestHash,
              tenantId: current.tenantId,
              resultUserId: user.id,
              expiresAt: new Date(Date.now() + AUTH_REQUEST_RETENTION_MS),
            },
          });
          await transaction.auditLog.create({
            data: {
              tenantId: current.tenantId,
              actorId: user.id,
              action: "invitation.accept",
              resourceType: "invitation",
              resourceId: current.id,
              metadata: {
                method: mode,
                ...(current.chatId ? { chatId: current.chatId } : {}),
              },
            },
          });
          return {
            invitation: accepted,
            user,
            deduplicated: false,
            provisioned: !existingUser,
          };
        },
        { isolationLevel: "ReadCommitted" },
      );
    } catch (error) {
      const response = error instanceof HttpException ? error.getResponse() : null;
      if (
        typeof response !== "object" ||
        response === null ||
        !("code" in response) ||
        response.code !== "INVITATION_NOT_PENDING"
      ) {
        throw error;
      }

      const [latest, completedRequest] = await Promise.all([
        this.prisma.invitation.findUnique({
          where: { id: invitation.id },
          include: { tenant: true },
        }),
        this.prisma.authRequest.findUnique({
          where: {
            scope_nonceHash: { scope: INVITATION_AUTH_SCOPE, nonceHash },
          },
        }),
      ]);
      if (
        !latest ||
        !completedRequest?.resultUserId ||
        completedRequest.requestHash !== requestHash ||
        latest.status !== "ACCEPTED" ||
        latest.acceptedById !== completedRequest.resultUserId ||
        latest.tenant.status !== "ACTIVE"
      ) {
        throw error;
      }
      const user = await this.prisma.user.findFirst({
        where: {
          tenantId: latest.tenantId,
          id: completedRequest.resultUserId,
          email: latest.email,
          status: "ACTIVE",
        },
      });
      const replayAllowed =
        user &&
        (mode === "existing"
          ? principal?.userId === user.id && principal.tenantId === user.tenantId
          : password !== null && user.passwordHash !== null &&
            (await argon2.verify(user.passwordHash, password)));
      if (!replayAllowed) {
        throw error;
      }
      result = {
        invitation: latest,
        user,
        deduplicated: true,
        provisioned: mode === "local",
      };
    }

    return {
      ...(await this.auth.createSession(result.user)),
      invitation: this.view(result.invitation),
      deduplicated: result.deduplicated,
      provisioned: result.provisioned,
    };
  }

  private listItem(
    invitation: Invitation & { invitedBy: { displayName: string } },
  ): InvitationListItem {
    return {
      ...this.view(invitation),
      invitedByName: invitation.invitedBy.displayName,
    };
  }

  private view(invitation: Invitation): InvitationView {
    return {
      id: invitation.id,
      email: invitation.email,
      displayName: invitation.displayName,
      chatId: invitation.chatId,
      role: "EMPLOYEE",
      status: invitation.status,
      expiresAt: invitation.expiresAt.toISOString(),
      acceptedAt: invitation.acceptedAt?.toISOString() ?? null,
      revokedAt: invitation.revokedAt?.toISOString() ?? null,
      createdAt: invitation.createdAt.toISOString(),
    };
  }

  private assertInvitableChat(
    chat: Pick<Chat, "type" | "scope"> | null,
    status: 409 | 410,
  ): void {
    if (
      !chat ||
      chat.scope !== "INTERNAL" ||
      (chat.type !== "GROUP" && chat.type !== "CHANNEL")
    ) {
      throw this.error(
        status,
        "INVITATION_TARGET_UNAVAILABLE",
        "Only available internal group chats and channels can accept invitation-based membership.",
      );
    }
  }

  private hashToken(token: string): string {
    return createHash("sha256").update(`dchat-invite-v1:${token}`).digest("hex");
  }

  private async consumeRateLimit(
    action: string,
    ipAddress: string,
    discriminator: string,
    limit: number,
  ): Promise<void> {
    const bucket = this.fingerprint(
      ["auth-rate-v1", action, ipAddress || "all-addresses", discriminator].join(
        ":",
      ),
    );
    const result = await this.redis.consumeFixedWindow(
      `dchat:auth:rate:${bucket}`,
      limit,
      15 * 60,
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

  private error(
    status: number,
    code: string,
    message: string,
    extra: Record<string, unknown> = {},
  ): HttpException {
    return new HttpException({ code, message, ...extra }, status);
  }
}
