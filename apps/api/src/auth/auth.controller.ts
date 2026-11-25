import type { AuthSessionResponse, SessionUser } from "@d-chat/contracts";
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from "@nestjs/common";
import { RouteConfig } from "@nestjs/platform-fastify";

import type { AuthPrincipal } from "../common/auth-principal";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { Public } from "../common/decorators/public.decorator";
import { AuthService } from "./auth.service";
import { LoginDto } from "./dto/login.dto";
import { LogoutDto, RefreshSessionDto } from "./dto/refresh-session.dto";

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post("login")
  @RouteConfig({
    rateLimit: {
      max: 8,
      timeWindow: 60_000,
      ban: 3,
      exponentialBackoff: true,
      groupId: "auth-login",
    },
  })
  @HttpCode(HttpStatus.OK)
  login(@Body() body: LoginDto): Promise<AuthSessionResponse> {
    return this.auth.login(body);
  }

  @Public()
  @Post("refresh")
  @RouteConfig({
    rateLimit: {
      max: 30,
      timeWindow: 60_000,
      groupId: "auth-refresh",
    },
  })
  @HttpCode(HttpStatus.OK)
  refresh(@Body() body: RefreshSessionDto): Promise<AuthSessionResponse> {
    return this.auth.refresh(body.refreshToken);
  }

  @Get("me")
  me(@CurrentUser() principal: AuthPrincipal): Promise<SessionUser> {
    return this.auth.me(principal);
  }

  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: LogoutDto,
  ): Promise<void> {
    await this.auth.logout(principal, body.refreshToken);
  }

  @Post("sessions/revoke-all")
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeAll(
    @CurrentUser() principal: AuthPrincipal,
  ): Promise<void> {
    await this.auth.revokeAll(principal);
  }
}
