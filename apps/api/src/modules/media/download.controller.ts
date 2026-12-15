import {
  ConflictException, Controller, Delete, Get, Headers, HttpException, NotFoundException,
  Param, ParseUUIDPipe, Res, StreamableFile,
} from "@nestjs/common";
import type { FastifyReply } from "fastify";
import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { PrismaService } from "../../database/prisma.service";
import { ChatService } from "../chat/chat.service";
import { MediaStorage } from "./storage";

function byteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  const invalid = () => new HttpException("INVALID_RANGE", 416);
  if (!match || (!match[1] && !match[2])) throw invalid();
  const first = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const last = match[1] && match[2] ? Number(match[2]) : size - 1;
  if (![first, last, Number(match[2] ?? "")].every(Number.isSafeInteger) ||
      first >= size || last < first) throw invalid();
  return { first, last: Math.min(last, size - 1) };
}

@Controller("media")
export class DownloadController {
  constructor(
    private readonly chats: ChatService,
    private readonly prisma: PrismaService,
    private readonly storage: MediaStorage,
  ) {}

  @Get(":id")
  async download(
    @CurrentUser() user: AuthPrincipal, @Param("id", ParseUUIDPipe) id: string,
    @Headers("range") header: string | undefined, @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const file = await this.prisma.mediaObject.findFirst({
      where: { id, tenantId: user.tenantId, status: "AVAILABLE", chatId: { not: null },
        OR: [
          { messages: { some: { deletedAt: null } } },
          { messages: { none: {} }, uploaderId: user.userId },
        ] },
    });
    if (!file?.chatId) throw new NotFoundException("MEDIA_NOT_FOUND");
    await this.chats.assertMember(user, file.chatId);
    const range = header ? byteRange(header, file.size) : undefined;
    const length = range ? range.last - range.first + 1 : file.size;
    const contentRange = range && "bytes " + range.first + "-" + range.last + "/" + file.size;
    const body = await this.storage.get(file.objectKey, length, range);
    const inline = /^(audio\/|video\/|image\/|application\/pdf$|text\/plain$)/.test(file.mimeType);
    if (contentRange) reply.status(206).header("content-range", contentRange);
    reply.header("accept-ranges", "bytes")
      .header("cache-control", "private, no-store, max-age=0")
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'; sandbox");
    return new StreamableFile(body, {
      type: file.mimeType, length,
      disposition: (inline ? "inline" : "attachment") + "; filename*=UTF-8''" + encodeURIComponent(file.fileName),
    });
  }

  @Delete(":id")
  @AtomicAudit()
  async remove(@CurrentUser() user: AuthPrincipal, @Param("id", ParseUUIDPipe) id: string) {
    const { tenantId, userId } = user;
    const file = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "MediaObject" WHERE "tenantId" = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
      const row = await tx.mediaObject.findFirst({ where: { id, tenantId, uploaderId: userId } });
      if (!row?.chatId) throw new NotFoundException("MEDIA_NOT_FOUND");
      await this.chats.assertMember(user, row.chatId, tx);
      if (await tx.message.findFirst({ where: { tenantId, mediaId: id }, select: { id: true } })) {
        throw new ConflictException({ code: "MEDIA_ALREADY_ATTACHED", message: "Media is attached." });
      }
      if (row.status !== "DELETED") {
        await tx.mediaObject.update({ where: { id }, data: { status: "DELETED", deletedAt: new Date() } });
        await tx.auditLog.create({ data: {
          tenantId, actorId: userId, action: "media.delete_orphan", resourceType: "media",
          resourceId: id, metadata: { chatId: row.chatId, size: row.size, mimeType: row.mimeType },
        } });
      }
      return row;
    });
    const storageDeleted = await this.storage.remove(file.objectKey).then(() => true, () => false);
    return { deleted: true, storageDeleted, deduplicated: file.status === "DELETED" };
  }
}
