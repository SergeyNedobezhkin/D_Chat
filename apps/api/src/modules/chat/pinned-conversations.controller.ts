import type { PinnedConversationsResponse } from "@d-chat/contracts";
import { Body, Controller, Get, Put } from "@nestjs/common";

import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ReplacePinnedConversationsDto } from "./dto/chat.dto";
import { PinnedConversationsService } from "./pinned-conversations.service";

@Controller("pinned-conversations")
export class PinnedConversationsController {
  constructor(private readonly pins: PinnedConversationsService) {}

  @Get()
  list(@CurrentUser() user: AuthPrincipal): Promise<PinnedConversationsResponse> {
    return this.pins.list(user);
  }

  @Put()
  @AtomicAudit()
  replace(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: ReplacePinnedConversationsDto,
  ): Promise<PinnedConversationsResponse> {
    return this.pins.replace(user, body.conversationIds);
  }
}
