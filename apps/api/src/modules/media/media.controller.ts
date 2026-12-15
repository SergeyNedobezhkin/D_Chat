import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Controller, ForbiddenException, Logger, Param, ParseUUIDPipe, Post, Req, Res,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { PrismaService } from "../../database/prisma.service";
import { ChatService } from "../chat/chat.service";
import { verifyContent } from "./content";
import { MediaStorage } from "./storage";
import { receiveUpload, recordingAccess } from "./receive-upload";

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

  @Post()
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
      const file = await receiveUpload(request.raw, path, recordingAccess(this.config, tenantId));
      const { purpose, mimeType, size, durationMs, fileName } = file;
      await verifyContent(path, purpose, mimeType);
      const id = randomUUID();
      const objectKey = "tenants/" + tenantId + "/conversations/" + chatId + "/" + id;
      await this.storage.put(objectKey, path, file);
      try {
        const row = await this.prisma.$transaction(async tx => {
          if (!(await this.chats.assertMember(user, chatId, tx)).canPost) throw new ForbiddenException("POSTING_DISABLED");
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
          createdAt: row.createdAt.toISOString(), url: "/" + this.config.getOrThrow<string>("API_PREFIX") + "/media/" + id,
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
