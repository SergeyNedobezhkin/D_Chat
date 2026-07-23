import {
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from "@nestjs/common";

import type { AuthPrincipal } from "../common/auth-principal";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { Roles } from "../common/decorators/roles.decorator";
import { OutboxService } from "./outbox.service";

@Roles("OWNER", "ADMIN", "SECURITY_ADMIN")
@Controller("operations/outbox")
export class OutboxAdminController {
  constructor(private readonly outbox: OutboxService) {}

  @Post(":eventId/retry")
  @HttpCode(HttpStatus.NO_CONTENT)
  retry(
    @CurrentUser() principal: AuthPrincipal,
    @Param("eventId", ParseUUIDPipe) eventId: string,
  ): Promise<void> {
    return this.outbox.retryFailed(principal.tenantId, eventId);
  }
}
