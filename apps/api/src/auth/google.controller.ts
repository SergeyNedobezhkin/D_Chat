import { Body, Controller, Header, HttpCode, Param, Post, Req } from "@nestjs/common";
import { RouteConfig } from "@nestjs/platform-fastify";
import type { FastifyRequest } from "fastify";
import { Public } from "../common/decorators/public.decorator";
import { googleLimit } from "./google-protocol";
import { GoogleService } from "./google.service";

@Controller("auth/oauth/google")
export class GoogleController {
  constructor(private readonly google: GoogleService) {}

  @Public()
  @Post(":operation")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  @RouteConfig({ rateLimit: googleLimit })
  async handle(
    @Param("operation") operation: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    try {
      return await this.google.handle(operation, body, req.headers["x-dchat-proof"], req.id);
    } catch (error) {
      // No tenant can safely be inferred from a missing or previously consumed flow.
      req.log.warn({ provider: "google", requestId: req.id }, "OAuth request denied");
      throw error;
    }
  }
}
