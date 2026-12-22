import type { ProfileView } from "@d-chat/contracts";
import { Body, Controller, Get, Patch, Req } from "@nestjs/common";

import type { AuthPrincipal } from "../common/auth-principal";
import { AtomicAudit } from "../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { AuthService } from "./auth.service";
import type { FastifyRequest } from "fastify";

@Controller("profile")
export class ProfileController {
  constructor(private readonly auth: AuthService) {}

  @Get()
  get(@CurrentUser() principal: AuthPrincipal): Promise<ProfileView> {
    return this.auth.getProfile(principal);
  }

  @Patch()
  @AtomicAudit()
  update(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ): Promise<ProfileView> {
    return this.auth.updateProfile(principal, body, request.id);
  }
}
