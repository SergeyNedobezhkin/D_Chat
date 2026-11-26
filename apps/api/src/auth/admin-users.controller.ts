import type { ListAdminUsersResponse } from "@d-chat/contracts";
import { Controller, Get, Query } from "@nestjs/common";

import type { AuthPrincipal } from "../common/auth-principal";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { Roles } from "../common/decorators/roles.decorator";
import { AdminUsersService } from "./admin-users.service";
import { ListAdminUsersQueryDto } from "./dto/list-admin-users.dto";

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
}
