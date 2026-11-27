import type {
  AddChatMemberResponse,
  ChatSummary,
  CreateChatResponse,
  CursorPage,
  DeleteChatResponse,
  MessageView,
  RemoveChatMemberResponse,
} from "@d-chat/contracts";
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import type { FastifyReply } from "fastify";

import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ChatService } from "./chat.service";
import {
  AddChatMemberDto,
  CreateChatDto,
  ListChatsQueryDto,
  ListMessagesQueryDto,
  MarkMessageReadDto,
  SendMessageDto,
} from "./dto/chat.dto";

@Controller("chats")
export class ChatController {
  constructor(private readonly chats: ChatService) {}

  @Post()
  @AtomicAudit()
  async create(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: CreateChatDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<CreateChatResponse> {
    const result = await this.chats.createChat(user, body);
    reply.status(result.deduplicated ? HttpStatus.OK : HttpStatus.CREATED);
    return result;
  }

  @Post(":chatId/members")
  @AtomicAudit()
  async addMember(
    @CurrentUser() user: AuthPrincipal,
    @Param("chatId", ParseUUIDPipe) chatId: string,
    @Body() body: AddChatMemberDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AddChatMemberResponse> {
    const result = await this.chats.addMember(user, chatId, body.userId);
    reply.status(result.deduplicated ? HttpStatus.OK : HttpStatus.CREATED);
    return result;
  }

  @Delete(":chatId/members/:userId")
  @AtomicAudit()
  removeMember(
    @CurrentUser() user: AuthPrincipal,
    @Param("chatId", ParseUUIDPipe) chatId: string,
    @Param("userId", ParseUUIDPipe) userId: string,
  ): Promise<RemoveChatMemberResponse> {
    return this.chats.removeMember(user, chatId, userId);
  }

  @Delete(":chatId")
  @AtomicAudit()
  deleteChat(
    @CurrentUser() user: AuthPrincipal,
    @Param("chatId", ParseUUIDPipe) chatId: string,
  ): Promise<DeleteChatResponse> {
    return this.chats.deleteChat(user, chatId);
  }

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

  @Get(":chatId")
  getChat(
    @CurrentUser() user: AuthPrincipal,
    @Param("chatId", ParseUUIDPipe) chatId: string,
  ): Promise<ChatSummary> {
    return this.chats.getChat(user, chatId);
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
