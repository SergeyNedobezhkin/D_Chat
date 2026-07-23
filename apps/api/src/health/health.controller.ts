import {
  Controller,
  Get,
  ServiceUnavailableException,
} from "@nestjs/common";

import { Public } from "../common/decorators/public.decorator";
import { PrismaService } from "../database/prisma.service";
import { RedisService } from "../redis/redis.service";

@Public()
@Controller("health")
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Get("live")
  liveness(): { status: "ok"; timestamp: string } {
    return { status: "ok", timestamp: new Date().toISOString() };
  }

  @Get("ready")
  async readiness(): Promise<{
    status: "ok";
    dependencies: { postgres: "ok"; redis: "ok" };
  }> {
    try {
      await Promise.all([
        this.prisma.$queryRaw`SELECT 1`,
        this.redis.ping(),
      ]);
      return {
        status: "ok",
        dependencies: { postgres: "ok", redis: "ok" },
      };
    } catch {
      throw new ServiceUnavailableException("Dependency check failed");
    }
  }
}
