import type { EffectiveFlags, FeatureFlagList } from "@d-chat/contracts";
import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, Patch, Req } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyRequest } from "fastify";
import type { AuthPrincipal } from "../common/auth-principal";
import { AtomicAudit } from "../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { Roles } from "../common/decorators/roles.decorator";
import { PrismaService } from "../database/prisma.service";
import { parseFlag, readFlags } from "./policy";

function rejectQuery(request: FastifyRequest) {
  if (request.url.includes("?")) throw new BadRequestException("Query parameters are not supported");
}

@Controller()
export class FeatureFlagsController {
  constructor(private readonly db: PrismaService, private readonly config: ConfigService) {}

  @Get("feature-flags")
  async effective(@CurrentUser() user: AuthPrincipal, @Req() req: FastifyRequest): Promise<EffectiveFlags> {
    rejectQuery(req);
    return (await readFlags(this.db, this.config, user.tenantId)).effective;
  }

  @Roles("OWNER", "ADMIN")
  @Get("admin/feature-flags")
  async list(@CurrentUser() user: AuthPrincipal, @Req() req: FastifyRequest): Promise<FeatureFlagList> {
    rejectQuery(req);
    const { flags } = await readFlags(this.db, this.config, user.tenantId);
    return { flags };
  }

  @Roles("OWNER", "ADMIN")
  @Patch("admin/feature-flags/:key")
  @AtomicAudit()
  async update(@CurrentUser() user: AuthPrincipal, @Param("key") input: string,
    @Body() body: unknown, @Req() req: FastifyRequest): Promise<FeatureFlagList> {
    rejectQuery(req);
    const { key, enabled } = parseFlag(input, body);
    const { tenantId, userId: updatedBy } = user;
    return this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Tenant" WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
      const actor = await tx.user.findFirst({
        where: { id: updatedBy, tenantId, status: "ACTIVE", tenant: { status: "ACTIVE" },
          roles: { hasSome: ["OWNER", "ADMIN"] } },
        select: { id: true },
      });
      if (!actor) throw new ForbiddenException();
      const where = { tenantId_key: { tenantId, key } };
      const previous = await tx.tenantFeatureFlag.findUnique({ where });
      if ((previous?.enabled ?? true) !== enabled) {
        await tx.tenantFeatureFlag.upsert({
          where, create: { tenantId, key, enabled, updatedBy }, update: { enabled, updatedBy },
        });
        await tx.auditLog.create({ data: {
          tenantId, actorId: updatedBy, resourceType: "feature_flag", resourceId: key,
          action: "admin.feature_flag.update", metadata: { key, enabled, requestId: req.id },
        } });
      }
      const { flags } = await readFlags(tx, this.config, tenantId);
      return { flags };
    });
  }
}
