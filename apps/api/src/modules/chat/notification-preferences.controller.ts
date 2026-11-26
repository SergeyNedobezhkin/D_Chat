import type { ConversationNotificationPreferencesResponse } from "@d-chat/contracts";
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
} from "@nestjs/common";

import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { UpdateConversationNotificationPreferencesDto } from "./dto/chat.dto";
import { NotificationPreferencesService } from "./notification-preferences.service";

@Controller("conversations")
export class NotificationPreferencesController {
  constructor(private readonly preferences: NotificationPreferencesService) {}

  @Get(":conversationId/notification-preferences")
  get(
    @CurrentUser() user: AuthPrincipal,
    @Param("conversationId", ParseUUIDPipe) conversationId: string,
  ): Promise<ConversationNotificationPreferencesResponse> {
    return this.preferences.get(user, conversationId);
  }

  @Patch(":conversationId/notification-preferences")
  @AtomicAudit()
  update(
    @CurrentUser() user: AuthPrincipal,
    @Param("conversationId", ParseUUIDPipe) conversationId: string,
    @Body() body: UpdateConversationNotificationPreferencesDto,
  ): Promise<ConversationNotificationPreferencesResponse> {
    return this.preferences.update(user, conversationId, body);
  }

  @Delete(":conversationId/notification-preferences")
  @AtomicAudit()
  reset(
    @CurrentUser() user: AuthPrincipal,
    @Param("conversationId", ParseUUIDPipe) conversationId: string,
  ): Promise<ConversationNotificationPreferencesResponse> {
    return this.preferences.reset(user, conversationId);
  }
}
