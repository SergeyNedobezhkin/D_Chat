import {
  BadRequestException, Body, Controller, ForbiddenException, HttpCode, HttpException,
  Post, Req, ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { RouteConfig } from "@nestjs/platform-fastify";
import { isEmail } from "class-validator";
import type { FastifyRequest } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Public } from "../common/decorators/public.decorator";
import { RecoveryService } from "./recovery.service";
import { publicOrigin, validReset } from "./recovery-protocol";

const limits = { rateLimit: { max: 60, timeWindow: 60000, groupId: "password-recovery" } };
const invalid = () => new BadRequestException("Invalid recovery request");

@Controller("auth/recovery")
export class RecoveryController {
  constructor(private readonly service: RecoveryService, private readonly config: ConfigService) {}

  // Keep the raw JSON types. Global DTO coercion must never turn numbers into passwords.
  private parse(op: "request" | "reset", raw: unknown, req: FastifyRequest) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid();
    const body = raw as Record<string, unknown>;
    const payload = JSON.stringify(body);
    const fields = ["organizationSlug", "origin", ...(op === "request" ? ["email"] : ["secret", "password"])];
    if (Buffer.byteLength(payload) > 4096 || Object.keys(body).length !== fields.length ||
        fields.some(field => typeof body[field] !== "string")) throw invalid();
    const proof = req.headers["x-dchat-proof"];
    const expected = createHmac("sha256", this.config.getOrThrow<string>("DCHAT_AUTH_SECRET"))
      .update("recovery:" + op + ":" + payload).digest();
    if (typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof) ||
        !timingSafeEqual(expected, Buffer.from(proof, "hex"))) throw new ForbiddenException();
    const { organizationSlug, origin, email, password, secret } = body as Record<string, string>;
    if (!organizationSlug || !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(organizationSlug)) throw invalid();
    if (!origin || !publicOrigin(origin, this.config.getOrThrow<string>("APP_ORIGIN")))
      throw new ServiceUnavailableException();
    return { organizationSlug, origin, email, password, secret, ip: req.ip, requestId: req.id };
  }

  @Public()
  @Post("request")
  @RouteConfig(limits)
  @HttpCode(202)
  async request(@Body() raw: unknown, @Req() req: FastifyRequest) {
    const input = this.parse("request", raw, req);
    const email = input.email?.trim().toLowerCase();
    if (!email || email.length > 320 || !isEmail(email)) throw invalid();
    try {
      await Promise.all([this.service.request({ ...input, email }), new Promise(resolve => setTimeout(resolve, 120))]);
      return { accepted: true };
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 429) throw error;
      throw new ServiceUnavailableException();
    }
  }

  @Public()
  @Post("reset")
  @RouteConfig(limits)
  @HttpCode(204)
  async reset(@Body() raw: unknown, @Req() req: FastifyRequest) {
    const input = this.parse("reset", raw, req);
    const { secret, password } = input;
    if (!secret || !password || !validReset(secret, password)) throw invalid();
    let ok;
    try {
      ok = await this.service.reset({ ...input, secret, password });
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 429) throw error;
      throw new ServiceUnavailableException();
    }
    if (!ok) throw invalid();
  }
}
