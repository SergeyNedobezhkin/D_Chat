import type {
  AdminUserView,
  ListAdminUsersResponse,
} from "@d-chat/contracts";
import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import type { AuthPrincipal } from "../common/auth-principal";
import { PrismaService } from "../database/prisma.service";
import {
  decodeCursor,
  encodeCursor,
} from "../modules/chat/chat-cursor";
import type { ListAdminUsersQueryDto } from "./dto/list-admin-users.dto";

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
      select: adminUserSelect,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      users: page.map(toAdminUser),
      cursor:
        rows.length > input.limit && last
          ? encodeCursor("user", last.createdAt, last.id)
          : null,
    };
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
