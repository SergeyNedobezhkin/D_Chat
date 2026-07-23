import type { TenantLimits } from "@d-chat/contracts";
import { Body, Controller, Get, Put } from "@nestjs/common";

import type { AuthPrincipal } from "../common/auth-principal";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { Roles } from "../common/decorators/roles.decorator";
import { UpdateTenantLimitsDto } from "./dto/update-tenant-limits.dto";
import { TenantLimitsService } from "./tenant-limits.service";

@Roles("OWNER", "ADMIN")
@Controller("tenant/limits")
export class TenantLimitsController {
  constructor(private readonly limits: TenantLimitsService) {}

  @Get()
  get(@CurrentUser() principal: AuthPrincipal): Promise<TenantLimits> {
    return this.limits.get(principal.tenantId);
  }

  @Put()
  update(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: UpdateTenantLimitsDto,
  ): Promise<TenantLimits> {
    return this.limits.update(principal.tenantId, body);
  }
}
