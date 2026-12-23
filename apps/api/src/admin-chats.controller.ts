import { CHAT_SCOPES, CHAT_TYPES, type AdminChatList } from "@d-chat/contracts";
import { BadRequestException, Controller, Get, InternalServerErrorException, Req } from "@nestjs/common";
import type { FastifyRequest } from "fastify";

import type { AuthPrincipal } from "./common/auth-principal";
import { CurrentUser } from "./common/decorators/current-user.decorator";
import { Roles } from "./common/decorators/roles.decorator";
import { PrismaService } from "./database/prisma.service";
import { decodeCursor, encodeCursor } from "./modules/chat/chat-cursor";

function parse(request: FastifyRequest) {
  const invalid = () => new BadRequestException("Invalid catalog parameters");
  if (request.headers["transfer-encoding"] !== undefined ||
      Number(request.headers["content-length"] ?? 0) !== 0 || request.body !== undefined) throw invalid();

  const params = new URL(request.url, "http://localhost").searchParams;
  const keys = new Set<string>();
  for (const key of params.keys()) {
    if (keys.has(key) || !["q", "type", "scope", "limit", "cursor"].includes(key)) throw invalid();
    keys.add(key);
  }
  const q = params.get("q")?.trim() ?? "";
  const type = CHAT_TYPES.find(value => value === params.get("type"));
  const scope = CHAT_SCOPES.find(value => value === params.get("scope"));
  const size = params.get("limit") ?? "30";
  if (q.length > 100 || q.includes("\0") || (params.has("type") && !type) ||
      (params.has("scope") && !scope) || !/^(?:[1-9]\d?|100)$/.test(size)) throw invalid();

  const token = params.get("cursor");
  const cursor = token === null ? null : decodeCursor(token, "admin-chat");
  if (cursor && (typeof cursor.id !== "string" || encodeCursor("admin-chat", cursor.at, cursor.id) !== token)) throw invalid();
  return { q, type, scope, limit: Number(size), cursor };
}

function count(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new InternalServerErrorException();
  return value;
}

@Roles("OWNER", "ADMIN")
@Controller("admin/chats")
export class AdminChatsController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  async get(@CurrentUser() user: AuthPrincipal, @Req() request: FastifyRequest): Promise<AdminChatList> {
    const { tenantId } = user;
    const { q, type, scope, limit, cursor } = parse(request);
    try {
      const rows = await this.db.chat.findMany({
        where: {
          tenantId,
          ...(type && { type }),
          ...(scope && { scope }),
          // Prisma translates contains to ILIKE. Search for literal title characters.
          ...(q && { title: { contains: q.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" } }),
          ...(cursor && { OR: [
            { createdAt: { lt: cursor.at } },
            { createdAt: cursor.at, id: { lt: cursor.id } },
          ] }),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
        select: { id: true, title: true, type: true, scope: true, createdAt: true, updatedAt: true },
      });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      if (!last) return { chats: [], cursor: null };

      const where = { tenantId, chatId: { in: page.map(row => row.id) } };
      const [members, messages] = await Promise.all([
        this.db.chatMember.groupBy({ where, by: ["chatId"], _count: { _all: true } }),
        this.db.message.groupBy({ where, by: ["chatId"], _count: { _all: true }, _max: { createdAt: true } }),
      ]);
      const sizes = new Map(members.map(row => [row.chatId, row._count._all]));
      const activity = new Map(messages.map(row => [row.chatId, row]));
      return {
        chats: page.map(({ id, title, type, scope, createdAt, updatedAt }) => {
          const stats = activity.get(id);
          return {
            id, title, type, scope,
            memberCount: count(sizes.get(id) ?? 0),
            messageCount: count(stats?._count._all ?? 0),
            lastMessageAt: stats?._max.createdAt?.toISOString() ?? null,
            createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString(),
          };
        }),
        cursor: rows.length > limit ? encodeCursor("admin-chat", last.createdAt, last.id) : null,
      };
    } catch {
      throw new InternalServerErrorException();
    }
  }
}
