import type { ToggleMessageReactionResponse } from "@d-chat/contracts";
import {
  Body,
  Controller,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from "@nestjs/common";
import type { FastifyReply } from "fastify";

import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ToggleMessageReactionDto } from "./dto/chat.dto";
import { MessageReactionService } from "./message-reaction.service";

@Controller("conversations")
export class MessageReactionController {
  constructor(private readonly reactions: MessageReactionService) {}

  @Post(":conversationId/messages/:messageId/reactions")
  @AtomicAudit()
  async toggle(
    @CurrentUser() user: AuthPrincipal,
    @Param("conversationId", ParseUUIDPipe) conversationId: string,
    @Param("messageId", ParseUUIDPipe) messageId: string,
    @Body() body: ToggleMessageReactionDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ToggleMessageReactionResponse> {
    const result = await this.reactions.toggle(
      user,
      conversationId,
      messageId,
      body,
    );
    reply.status(result.changed ? HttpStatus.CREATED : HttpStatus.OK);
    return result;
  }
}
