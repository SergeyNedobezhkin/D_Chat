import type { ListAdminAuditResponse } from "@d-chat/contracts";
import { Controller, Get, Query } from "@nestjs/common";

import type { AuthPrincipal } from "../common/auth-principal";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { Roles } from "../common/decorators/roles.decorator";
import { AuditService } from "./audit.service";
import { ListAdminAuditQueryDto } from "./dto/list-admin-audit.dto";

@Roles("OWNER", "ADMIN")
@Controller("admin/audit")
export class AdminAuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  list(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: ListAdminAuditQueryDto,
  ): Promise<ListAdminAuditResponse> {
    return this.audit.listAdmin(principal, query);
  }
}
