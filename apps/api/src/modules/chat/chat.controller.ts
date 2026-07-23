import type {
  ChatSummary,
  CursorPage,
  MessageView,
} from "@d-chat/contracts";
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from "@nestjs/common";

import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ChatService } from "./chat.service";
import {
  ListChatsQueryDto,
  ListMessagesQueryDto,
  MarkMessageReadDto,
  SendMessageDto,
} from "./dto/chat.dto";

@Controller("chats")
export class ChatController {
  constructor(private readonly chats: ChatService) {}

  @Get()
  list(@CurrentUser() user: AuthPrincipal): Promise<ChatSummary[]> {
    return this.chats.listChats(user);
  }

  @Get("page")
  listPage(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: ListChatsQueryDto,
  ): Promise<CursorPage<ChatSummary>> {
    return this.chats.listChatsPage(user, query);
  }

  @Get(":chatId/messages")
  listMessages(
    @CurrentUser() user: AuthPrincipal,
    @Param("chatId", ParseUUIDPipe) chatId: string,
    @Query() query: ListMessagesQueryDto,
  ): Promise<CursorPage<MessageView>> {
    return this.chats.listMessages(user, chatId, query);
  }

  @Post(":chatId/messages")
  @AtomicAudit()
  sendMessage(
    @CurrentUser() user: AuthPrincipal,
    @Param("chatId", ParseUUIDPipe) chatId: string,
    @Body() body: SendMessageDto,
  ): Promise<MessageView> {
    return this.chats.sendMessage(user, chatId, body);
  }

  @Post(":chatId/read")
  @AtomicAudit()
  @HttpCode(HttpStatus.NO_CONTENT)
  async markRead(
    @CurrentUser() user: AuthPrincipal,
    @Param("chatId", ParseUUIDPipe) chatId: string,
    @Body() body: MarkMessageReadDto,
  ): Promise<void> {
    await this.chats.markRead(user, chatId, body.messageId);
  }
}
