import { assertMediaPrincipal } from "./access";
import { readable } from "./clam";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Controller, HttpCode, Get, Post, Delete, Req, Res, Param, ParseUUIDPipe, StreamableFile,
  NotFoundException, UnsupportedMediaTypeException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { PrismaService } from "../../database/prisma.service";
import { AuthService } from "../../auth/auth.service";
import { verifyContent } from "./content";
import { MediaStorage } from "./storage";
import { receiveUpload } from "./receive-upload";

@Controller()
export class AvatarController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly storage: MediaStorage,
  ) {}

  @Get("users/:id/avatar")
  async get(@CurrentUser() user: AuthPrincipal, @Param("id", ParseUUIDPipe) id: string,
    @Res({passthrough: true}) reply: FastifyReply) {
    if (user.roles.includes("CUSTOMER") && id !== user.userId) {
      const shared = await this.prisma.chatMember.findFirst({
        where: { userId: user.userId, tenantId: user.tenantId, role: "GUEST",
          chat: { type: "CLIENT", scope: "EXTERNAL", members: { some: { userId: id } } } },
        select: { chatId: true },
      });
      if (!shared) throw new NotFoundException("AVATAR_NOT_FOUND");
    }
    const row = await this.prisma.mediaObject.findFirst({
      where: { tenantId: user.tenantId, uploaderId: id, purpose: "AVATAR", ...readable },
    });
    if (!row) throw new NotFoundException("AVATAR_NOT_FOUND");
    const stream = await this.storage.get(row.objectKey, row.size);
    reply.header("cache-control", "private, no-store")
      .header("content-security-policy", "default-src 'none'; sandbox")
      .header("x-content-type-options", "nosniff");
    return new StreamableFile(stream, { type: row.mimeType, length: row.size, disposition: "inline" });
  }

  @Post("profile/avatar")
  @HttpCode(202)
  @AtomicAudit()
  async upload(@CurrentUser() user: AuthPrincipal, @Req() request: FastifyRequest,
    @Res({passthrough: true}) reply: FastifyReply) {
    const dir = await mkdtemp(join(tmpdir(), "dchat-avatar-"));
    const path = join(dir, "upload");
    try {
      const file = await receiveUpload(request.raw, path, { voice: false, video: false }, true);
      if (!/^image\/(jpeg|png|gif|webp)$/.test(file.mimeType)) throw new UnsupportedMediaTypeException("AVATAR_TYPE_FORBIDDEN");
      await verifyContent(path, "attachment", file.mimeType);
      const id = randomUUID();
      const objectKey = "tenants/" + user.tenantId + "/avatars/" + user.userId + "/" + id;
      await this.storage.put(objectKey, path, file);
      try {
        await this.replace(user, { id, objectKey, mimeType: file.mimeType, size: file.size, fileName: file.fileName });
        return { requestId: request.id, upload: { id, scanStatus: "PENDING" } };
      } catch (error) {
        await this.storage.compensate(objectKey);
        throw error;
      }
    } catch (error) {
      if (!request.raw.complete) reply.header("connection", "close");
      throw error;
    } finally { await rm(dir, {recursive:true,force:true}); }
  }

  @Delete("profile/avatar")
  @AtomicAudit()
  async remove(@CurrentUser() user: AuthPrincipal) {
    await this.replace(user);
    return { profile: await this.auth.getProfile(user) };
  }

  private async replace(user: AuthPrincipal, file?: {
    id: string; objectKey: string; fileName: string; mimeType: string; size: number;
  }) {
    const { userId, tenantId } = user;
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE "tenantId" = ${tenantId}::uuid AND id = ${userId}::uuid FOR UPDATE`;
      await assertMediaPrincipal(tx, user);
      await tx.mediaObject.updateMany({
        where: { tenantId, uploaderId: userId, purpose: "AVATAR", status: "AVAILABLE",
          scanStatus: file ? "PENDING" : { in: ["CLEAN", "PENDING"] } },
        data: { status: "DELETED", deletedAt: new Date() },
      });
      if (file) await tx.mediaObject.create({ data: { ...file, tenantId, uploaderId: userId, purpose: "AVATAR" } });
      else await tx.user.update({ where: { tenantId_id: { tenantId, id: userId } }, data: { avatarUrl: null } });
      await tx.auditLog.create({ data: {
        tenantId, actorId: userId, action: file ? "profile.avatar.pending" : "profile.avatar.deleted",
        resourceType: "user", resourceId: userId,
      } });
    });
  }
}
