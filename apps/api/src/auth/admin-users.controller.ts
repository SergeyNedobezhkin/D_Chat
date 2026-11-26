import type {
  ListAdminUsersResponse,
  UpdateAdminUserResponse,
} from "@d-chat/contracts";
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";

import type { AuthPrincipal } from "../common/auth-principal";
import { AtomicAudit } from "../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { Roles } from "../common/decorators/roles.decorator";
import { AdminUsersService } from "./admin-users.service";
import { ListAdminUsersQueryDto } from "./dto/list-admin-users.dto";
import { UpdateAdminUserDto } from "./dto/update-admin-user.dto";

@Roles("OWNER", "ADMIN")
@Controller("admin/users")
export class AdminUsersController {
  constructor(private readonly users: AdminUsersService) {}

  @Get()
  list(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: ListAdminUsersQueryDto,
  ): Promise<ListAdminUsersResponse> {
    return this.users.list(principal, query);
  }

  @Patch(":userId")
  @AtomicAudit()
  update(
    @CurrentUser() principal: AuthPrincipal,
    @Param("userId", ParseUUIDPipe) userId: string,
    @Body() body: UpdateAdminUserDto,
    @Req() request: FastifyRequest,
  ): Promise<UpdateAdminUserResponse> {
    return this.users.update(principal, userId, body, String(request.id));
  }
}
