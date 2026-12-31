import { assertMediaPrincipal } from "./access";
import { readable } from "./clam";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Controller, HttpCode, ForbiddenException, Get, Logger, Param, ParseUUIDPipe, Post, Req, Res,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { PrismaService } from "../../database/prisma.service";
import { ChatService } from "../chat/chat.service";
import { verifyContent } from "./content";
import { mediaView } from "./view";
import { MediaStorage } from "./storage";
import { commitFlags, enforce, recordingPermissions } from "../../feature-flags/policy";
import { receiveUpload } from "./receive-upload";

const purposes = { voice: "VOICE", "video-message": "VIDEO_MESSAGE", attachment: "ATTACHMENT" } as const;

@Controller("conversations/:chatId/media")
export class MediaController {
  private readonly logger = new Logger(MediaController.name);
  constructor(
    private readonly chats: ChatService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly storage: MediaStorage,
  ) {}

  @Get("access")
  async access(@CurrentUser() user: AuthPrincipal, @Param("chatId", ParseUUIDPipe) chatId: string) {
    const { canPost } = await this.chats.assertMember(user, chatId);
    return recordingPermissions(this.prisma, this.config, user.tenantId, canPost);
  }

  @Get()
  async list(@CurrentUser() user: AuthPrincipal, @Param("chatId", ParseUUIDPipe) chatId: string) {
    const { canPost } = await this.chats.assertMember(user, chatId);
    const where = { tenantId: user.tenantId, chatId, deletedAt: null, senderId: { not: null } };
    const orderBy = [{ createdAt: "desc" }, { id: "desc" }] as const;
    const [files, texts] = await Promise.all([
      this.prisma.message.findMany({
        where: { ...where, media: { is: readable } },
        orderBy: [...orderBy], take: 200, include: { media: true, sender: { select: { displayName: true } } },
      }),
      this.prisma.message.findMany({
        where: { ...where, kind: "TEXT", text: { contains: "http", mode: "insensitive" } },
        orderBy: [...orderBy], take: 500, select: { id: true, text: true, createdAt: true, sender: { select: { displayName: true } } },
      }),
    ]);
    const media = files.map(message => ({
      ...mediaView(message.media!, this.config.getOrThrow<string>("API_PREFIX")),
      messageId: message.id, messageBody: message.text ?? "", senderName: message.sender!.displayName,
      messageCreatedAt: message.createdAt.toISOString(),
    }));
    const links = [];
    const seen = new Set<string>();
    outer: for (const message of texts) {
      for (const match of message.text!.matchAll(/https?:\/\/[^\s<>"'`]+/giu)) {
        let url: URL;
        try { url = new URL(match[0].replace(/[),.;!?\]}]+$/u, "").slice(0, 2048)); } catch { continue; }
        if (seen.has(url.href)) continue;
        seen.add(url.href);
        links.push({ messageId: message.id, url: url.href, host: url.hostname, messageBody: message.text!.slice(0, 240),
          senderName: message.sender!.displayName, createdAt: message.createdAt.toISOString() });
        if (links.length === 100) break outer;
      }
    }
    const access = await recordingPermissions(this.prisma, this.config, user.tenantId, canPost);
    return { media, links, recordingAccess: access };
  }

  @Post()
  @HttpCode(202)
  @AtomicAudit()
  async upload(
    @CurrentUser() user: AuthPrincipal, @Param("chatId", ParseUUIDPipe) chatId: string,
    @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { tenantId, userId: uploaderId } = user;
    if (!(await this.chats.assertMember(user, chatId)).canPost) throw new ForbiddenException("POSTING_DISABLED");
    const dir = await mkdtemp(join(tmpdir(), "dchat-media-"));
    const path = join(dir, "upload");
    try {
      const file = await receiveUpload(request.raw, path, await recordingPermissions(this.prisma, this.config, tenantId, true));
      const { purpose, mimeType, size, durationMs, fileName } = file;
      await verifyContent(path, purpose, mimeType);
      const id = randomUUID();
      const objectKey = "tenants/" + tenantId + "/conversations/" + chatId + "/" + id;
      await this.storage.put(objectKey, path, file);
      try {
        const row = await this.prisma.$transaction(async tx => {
          await assertMediaPrincipal(tx, user);
          if (!(await this.chats.assertMember(user, chatId, tx)).canPost) throw new ForbiddenException("POSTING_DISABLED");
          if (purpose !== "attachment") {
            enforce(await commitFlags(tx, this.config, tenantId), purpose === "voice" ? "VOICE" : "VIDEO", false);
          }
          const media = await tx.mediaObject.create({ data: {
            id, tenantId, chatId, uploaderId, objectKey, fileName, mimeType, size,
            durationMs, purpose: purposes[purpose],
          } });
          await tx.auditLog.create({ data: {
            tenantId, actorId: uploaderId, action: "media.upload", resourceType: "media", resourceId: id,
            metadata: { chatId, requestId: request.id, purpose, mimeType, size },
          } });
          return media;
        });
        return { requestId: request.id, upload: {
          id, conversationId: chatId, fileName, mimeType, size, durationMs, purpose,
          createdAt: row.createdAt.toISOString(), scanStatus: row.scanStatus,
        } };
      } catch (error) {
        try {
          // A lost commit acknowledgement must not destroy an attached object.
          if (!await this.prisma.mediaObject.findUnique({ where: { objectKey }, select: { id: true } })) {
            await this.storage.remove(objectKey);
          }
        } catch { this.logger.error("Media reconciliation required for " + id); }
        throw error;
      }
    } catch (error) {
      if (!request.raw.complete) reply.header("connection", "close");
      throw error;
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
}
