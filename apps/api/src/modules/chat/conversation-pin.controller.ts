import type { ConversationPinResponse } from "@d-chat/contracts";
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
} from "@nestjs/common";

import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ConversationPinService } from "./conversation-pin.service";
import { PinConversationMessageDto } from "./dto/chat.dto";

@Controller("conversations")
export class ConversationPinController {
  constructor(private readonly pins: ConversationPinService) {}

  @Get(":conversationId/pin")
  get(
    @CurrentUser() user: AuthPrincipal,
    @Param("conversationId", ParseUUIDPipe) conversationId: string,
  ): Promise<ConversationPinResponse> {
    return this.pins.get(user, conversationId);
  }

  @Put(":conversationId/pin")
  @AtomicAudit()
  put(
    @CurrentUser() user: AuthPrincipal,
    @Param("conversationId", ParseUUIDPipe) conversationId: string,
    @Body() body: PinConversationMessageDto,
  ): Promise<ConversationPinResponse> {
    return this.pins.put(user, conversationId, body.messageId);
  }

  @Delete(":conversationId/pin")
  @AtomicAudit()
  delete(
    @CurrentUser() user: AuthPrincipal,
    @Param("conversationId", ParseUUIDPipe) conversationId: string,
  ): Promise<ConversationPinResponse> {
    return this.pins.delete(user, conversationId);
  }
}
