import type {
  AddContactResponse,
  ContactView,
  DirectoryUser,
  ListContactsResponse,
  RemoveContactResponse,
  SearchUsersResponse,
  UserRole,
} from "@d-chat/contracts";
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";

import type { AuthPrincipal } from "../../common/auth-principal";
import { PrismaService } from "../../database/prisma.service";
import type {
  ListContactsQueryDto,
  SearchUsersQueryDto,
} from "./dto/contacts.dto";

const directoryUserSelect = {
  id: true,
  email: true,
  displayName: true,
  avatarUrl: true,
  roles: true,
  status: true,
  lastSeenAt: true,
} satisfies Prisma.UserSelect;

type DirectoryUserRecord = Prisma.UserGetPayload<{
  select: typeof directoryUserSelect;
}>;

@Injectable()
export class ContactsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    principal: AuthPrincipal,
    input: ListContactsQueryDto,
  ): Promise<ListContactsResponse> {
    const rows = await this.prisma.contact.findMany({
      where: {
        tenantId: principal.tenantId,
        ownerUserId: principal.userId,
        contactUser: {
          status: "ACTIVE",
          ...(input.q
            ? {
                OR: [
                  { displayName: { contains: input.q, mode: "insensitive" } },
                  { email: { contains: input.q, mode: "insensitive" } },
                ],
              }
            : {}),
        },
      },
      select: { contactUser: { select: directoryUserSelect } },
      orderBy: [
        { contactUser: { displayName: "asc" } },
        { contactUserId: "asc" },
      ],
      take: input.limit,
    });
    return {
      contacts: rows.map((row) => this.toContact(row.contactUser)),
    };
  }

  async search(
    principal: AuthPrincipal,
    input: SearchUsersQueryDto,
  ): Promise<SearchUsersResponse> {
    const baseWhere: Prisma.UserWhereInput = {
      tenantId: principal.tenantId,
      id: { not: principal.userId },
      status: "ACTIVE",
    };
    const orderBy: Prisma.UserOrderByWithRelationInput[] = [
      { displayName: "asc" },
      { id: "asc" },
    ];
    if (!input.q) {
      const users = await this.prisma.user.findMany({
        where: baseWhere,
        select: directoryUserSelect,
        orderBy,
        take: input.limit,
      });
      return { users: users.map((user) => this.toDirectoryUser(user)), cursor: null };
    }

    const exactUsers = await this.prisma.user.findMany({
      where: {
        ...baseWhere,
        OR: [
          { displayName: { equals: input.q, mode: "insensitive" } },
          { email: { equals: input.q, mode: "insensitive" } },
        ],
      },
      select: directoryUserSelect,
      orderBy,
      take: input.limit,
    });
    const remaining = input.limit - exactUsers.length;
    const matchingUsers = remaining
      ? await this.prisma.user.findMany({
          where: {
            ...baseWhere,
            id: { not: principal.userId, notIn: exactUsers.map((user) => user.id) },
            OR: [
              { displayName: { contains: input.q, mode: "insensitive" } },
              { email: { contains: input.q, mode: "insensitive" } },
            ],
          },
          select: directoryUserSelect,
          orderBy,
          take: remaining,
        })
      : [];
    return {
      users: [...exactUsers, ...matchingUsers].map((user) =>
        this.toDirectoryUser(user),
      ),
      cursor: null,
    };
  }

  async add(
    principal: AuthPrincipal,
    contactUserId: string,
    correlationId = randomUUID(),
  ): Promise<AddContactResponse> {
    if (contactUserId === principal.userId) {
      throw new ConflictException({
        code: "CONTACT_SELF",
        message: "You cannot add yourself as a contact.",
      });
    }
    const contact = await this.prisma.$transaction(async (transaction) => {
      const target = await transaction.user.findFirst({
        where: {
          tenantId: principal.tenantId,
          id: contactUserId,
          status: "ACTIVE",
        },
        select: directoryUserSelect,
      });
      if (!target) this.throwNotFound();
      await transaction.contact.createMany({
        data: {
          tenantId: principal.tenantId,
          ownerUserId: principal.userId,
          contactUserId,
        },
        skipDuplicates: true,
      });
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "contact.add",
          resourceType: "contact",
          resourceId: `${principal.userId}:${contactUserId}`,
          metadata: { contactUserId, correlationId },
        },
      });
      return target;
    });
    return { contact: this.toContact(contact) };
  }

  async remove(
    principal: AuthPrincipal,
    contactUserId: string,
    correlationId = randomUUID(),
  ): Promise<RemoveContactResponse> {
    await this.prisma.$transaction(async (transaction) => {
      await transaction.contact.deleteMany({
        where: {
          tenantId: principal.tenantId,
          ownerUserId: principal.userId,
          contactUserId,
        },
      });
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "contact.remove",
          resourceType: "contact",
          resourceId: `${principal.userId}:${contactUserId}`,
          metadata: { contactUserId, correlationId },
        },
      });
    });
    return { removed: true };
  }

  private toContact(user: DirectoryUserRecord): ContactView {
    return { ...this.toDirectoryUser(user), isContact: true };
  }

  private toDirectoryUser(user: DirectoryUserRecord): DirectoryUser {
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      roles: user.roles as UserRole[],
      status: "ACTIVE",
      lastSeenAt: user.lastSeenAt?.toISOString() ?? null,
    };
  }

  private throwNotFound(): never {
    throw new NotFoundException({
      code: "USER_NOT_FOUND",
      message: "The requested active user is unavailable.",
    });
  }
}
