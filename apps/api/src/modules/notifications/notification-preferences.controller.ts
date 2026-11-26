import type { NotificationPreferencesResponse } from "@d-chat/contracts";
import { Body, Controller, Get, Patch } from "@nestjs/common";

import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { UpdateNotificationPreferencesDto } from "./dto/update-notification-preferences.dto";
import { NotificationPreferencesService } from "./notification-preferences.service";

@Controller("notifications/preferences")
export class NotificationPreferencesController {
  constructor(private readonly preferences: NotificationPreferencesService) {}

  @Get()
  get(
    @CurrentUser() principal: AuthPrincipal,
  ): Promise<NotificationPreferencesResponse> {
    return this.preferences.get(principal);
  }

  @Patch()
  @AtomicAudit()
  update(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferencesResponse> {
    return this.preferences.update(principal, body);
  }
}
