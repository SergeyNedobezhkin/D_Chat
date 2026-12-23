import type {
  AdminUserStatus,
  AdminUserView,
  ListAdminUsersResponse,
  UpdateAdminUserResponse,
  UserRole,
} from "@d-chat/contracts";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";

import type { AuthPrincipal } from "../common/auth-principal";
import { PrismaService } from "../database/prisma.service";
import {
  decodeCursor,
  encodeCursor,
} from "../modules/chat/chat-cursor";
import type { ListAdminUsersQueryDto } from "./dto/list-admin-users.dto";
import type { UpdateAdminUserDto } from "./dto/update-admin-user.dto";

import { approvalDecision, approvalView, pendingOAuth } from "./approval";

const adminUserSelect = {
  id: true,
  email: true,
  displayName: true,
  avatarUrl: true,
  roles: true,
  status: true,
  lastSeenAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

type AdminUserRecord = Prisma.UserGetPayload<{
  select: typeof adminUserSelect;
}>;

@Injectable()
export class AdminUsersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    principal: AuthPrincipal,
    input: ListAdminUsersQueryDto,
  ): Promise<ListAdminUsersResponse> {
    const cursor = input.cursor
      ? decodeCursor(input.cursor, "user")
      : undefined;
    const conditions: Prisma.UserWhereInput[] = [
      { tenantId: principal.tenantId },
    ];
    if (input.approval) {
      if (input.status && input.status !== "INVITED") throw new BadRequestException("Invalid approval filter");
      conditions.push(pendingOAuth(principal.tenantId));
    }
    if (input.status) conditions.push({ status: input.status });
    if (input.role) conditions.push({ roles: { has: input.role } });
    if (input.q) {
      conditions.push({
        OR: [
          { displayName: { contains: input.q, mode: "insensitive" } },
          { email: { contains: input.q, mode: "insensitive" } },
        ],
      });
    }
    if (cursor) {
      conditions.push({
        OR: [
          { createdAt: { lt: cursor.at } },
          { createdAt: cursor.at, id: { lt: cursor.id } },
        ],
      });
    }

    const rows = await this.prisma.user.findMany({
      where: { AND: conditions },
      select: {
        ...adminUserSelect,
        identities: input.approval ? {
          where: { tenantId: principal.tenantId, activatedAt: null },
          select: { provider: true, activatedAt: true },
        } : false,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      users: page.map(row => input.approval
        ? { ...toAdminUser(row), oauthApproval: approvalView(row.identities) }
        : toAdminUser(row)),
      cursor:
        rows.length > input.limit && last
          ? encodeCursor("user", last.createdAt, last.id)
          : null,
    };
  }

  async update(
    principal: AuthPrincipal,
    userId: string,
    input: UpdateAdminUserDto,
    correlationId: string,
  ): Promise<UpdateAdminUserResponse> {
    if (!input.approve && input.roles === undefined && input.status === undefined) {
      throw new BadRequestException({
        code: "INVALID_BODY",
        message: "Specify roles, status or approval.",
      });
    }

    return this.prisma.$transaction(async (transaction) => {
      const tenants = await transaction.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Tenant" WHERE id = ${principal.tenantId}::uuid AND status = 'ACTIVE' FOR SHARE
      `;
      if (!tenants.length) throw new ForbiddenException();
      const lockedUsers = await transaction.$queryRaw<
        Array<{
          id: string;
          roles: UserRole[];
          status: AdminUserStatus;
        }>
      >`
        SELECT id, roles, status FROM "User"
        WHERE "tenantId" = ${principal.tenantId}::uuid
          AND (
            id = ${userId}::uuid
            OR id = ${principal.userId}::uuid
            OR (status = 'ACTIVE' AND 'OWNER' = ANY(roles))
          )
        ORDER BY id
        FOR UPDATE
      `;
      const actor = lockedUsers.find((row) => row.id === principal.userId);
      if (
        !actor ||
        actor.status !== "ACTIVE" ||
        !actor.roles.some((role) => role === "OWNER" || role === "ADMIN")
      ) {
        throw new ForbiddenException({
          code: "ADMIN_FORBIDDEN",
          message: "The administration console requires an active administrator.",
        });
      }
      const target = lockedUsers.find((row) => row.id === userId);
      if (!target) {
        throw new NotFoundException({
          code: "USER_NOT_FOUND",
          message: "User not found.",
        });
      }
      if (target.id === actor.id) {
        throw new ConflictException({
          code: "SELF_ADMIN_CHANGE_FORBIDDEN",
          message: "Use a second owner account to change your own administrative access.",
        });
      }

      const isOwner = actor.roles.includes("OWNER");
      const targetIsPrivileged = target.roles.some(
        (role) => role === "OWNER" || role === "ADMIN",
      );
      if (!isOwner && (input.roles !== undefined || targetIsPrivileged)) {
        throw new ForbiddenException({
          code: "OWNER_REQUIRED",
          message: "Only a workspace owner can change roles or manage administrators.",
        });
      }

      let pending;
      if (target.status === "INVITED" && (input.status || input.approve)) {
        const candidate = await transaction.user.findFirst({
          where: { ...pendingOAuth(principal.tenantId), id: target.id },
          select: { identities: {
            where: { tenantId: principal.tenantId, activatedAt: null },
            select: { provider: true, activatedAt: true },
          } },
        });
        if (candidate) pending = approvalView(candidate.identities);
      }
      const decision = approvalDecision(target.status, input, pending);
      if (decision === "deny") throw new ConflictException("Approval unavailable");
      if (input.roles && (target.roles.includes("CUSTOMER") || input.roles.includes("CUSTOMER"))) {
        throw new ForbiddenException("Customer access requires an invitation");
      }
      const roles = input.roles ?? target.roles;
      const status = decision === "approve" ? "ACTIVE" : input.status ?? target.status;
      const targetIsActiveOwner =
        target.status === "ACTIVE" && target.roles.includes("OWNER");
      const losesActiveOwner =
        targetIsActiveOwner &&
        (status !== "ACTIVE" || !roles.includes("OWNER"));
      if (losesActiveOwner) {
        const anotherActiveOwner = lockedUsers.some(
          (row) =>
            row.id !== target.id &&
            row.status === "ACTIVE" &&
            row.roles.includes("OWNER"),
        );
        if (!anotherActiveOwner) {
          throw new ConflictException({
            code: "LAST_OWNER_PROTECTED",
            message: "The last active workspace owner cannot be disabled or demoted.",
          });
        }
      }

      const rolesChanged =
        roles.length !== target.roles.length ||
        roles.some((role) => !target.roles.includes(role));
      const changed = rolesChanged || status !== target.status;
      const now = new Date();
      const updated = await transaction.user.update({
        where: {
          tenantId_id: { tenantId: principal.tenantId, id: target.id },
        },
        data: {
          roles,
          status,
          ...(changed ? { tokenVersion: { increment: 1 } } : {}),
        },
        select: adminUserSelect,
      });
      if (changed) {
        await transaction.refreshToken.updateMany({
          where: {
            tenantId: principal.tenantId,
            userId: target.id,
            revokedAt: null,
          },
          data: { revokedAt: now },
        });
      }
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: decision === "approve" ? "admin.user.oauth_approved" : "admin.user.update",
          resourceType: "user",
          resourceId: target.id,
          metadata: {
            requestId: correlationId,
            ...(decision === "approve" && { providers: pending?.providers }),
            before: { roles: target.roles, status: target.status },
            after: { roles, status },
          },
        },
      });
      return { user: toAdminUser(updated) };
    }, { timeout: 15_000 });
  }
}

function toAdminUser(row: AdminUserRecord): AdminUserView {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl,
    roles: row.roles,
    status: row.status,
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
