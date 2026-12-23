import {
  CLIENT_EVENTS,
  SERVER_EVENTS,
  type AccessTokenClaims,
  type ChatRoomCommand,
  type ConnectionReadyEvent,
  type MessageReadCommand,
  type MessageView,
  type SendMessageCommand,
  type SocketAck,
  type TypingChangedEvent,
  type TypingCommand,
  type UserRole,
} from "@d-chat/contracts";
import {
  HttpException,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import { JwtService } from "@nestjs/jwt";
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";

import type { AuthPrincipal } from "../common/auth-principal";
import { PrismaService } from "../database/prisma.service";
import {
  INTERNAL_CHAT_EVENTS,
  type InternalMessageCreatedEvent,
  type InternalMessageReadEvent,
} from "../modules/chat/chat.events";
import { ChatService } from "../modules/chat/chat.service";
import { RedisService } from "../redis/redis.service";
import { TenantLimitsService } from "../tenant-limits/tenant-limits.service";

const socketOrigins = (
  process.env.APP_ORIGIN ?? "http://localhost:3000"
)
  .split(",")
  .map((origin) => origin.trim());
const socketTransports =
  process.env.SOCKET_IO_ALLOW_POLLING === "true"
    ? (["websocket", "polling"] as const)
    : (["websocket"] as const);

@WebSocketGateway({
  namespace: "/chat",
  transports: socketTransports,
  cors: {
    origin: socketOrigins,
    credentials: true,
  },
  maxHttpBufferSize: 2 * 1024 * 1024,
})
export class ChatGateway implements OnGatewayConnection {
  private readonly logger = new Logger(ChatGateway.name);

  @WebSocketServer()
  private server!: Server;

  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly chats: ChatService,
    private readonly redis: RedisService,
    private readonly tenantLimits: TenantLimitsService,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    try {
      const { principal, expiresAtMs } = await this.authenticate(client);
      client.data.principal = principal;
      const expiryTimer = setTimeout(() => {
        client.emit(SERVER_EVENTS.ERROR, {
          code: "TOKEN_EXPIRED",
          message: "Access token expired; reconnect with a refreshed token",
        });
        client.disconnect(true);
      }, Math.max(0, expiresAtMs - Date.now()));
      expiryTimer.unref();
      client.once("disconnect", () => clearTimeout(expiryTimer));
      const event: ConnectionReadyEvent = {
        userId: principal.userId,
        tenantId: principal.tenantId,
        serverTime: new Date().toISOString(),
      };
      client.emit(SERVER_EVENTS.READY, event);
    } catch (error) {
      const response = this.errorResponse(error);
      client.emit(SERVER_EVENTS.ERROR, response.error);
      client.disconnect(true);
    }
  }

  @SubscribeMessage(CLIENT_EVENTS.CHAT_JOIN)
  async join(
    @ConnectedSocket() client: Socket,
    @MessageBody() command: ChatRoomCommand,
  ): Promise<SocketAck<{ chatId: string }>> {
    try {
      const principal = this.principal(client);
      const limits = await this.tenantLimits.get(principal.tenantId);
      await this.enforceRateLimit(
        principal,
        "join",
        limits.socketRoomChangesPerMinute,
        60,
      );
      this.requireUuid(command?.chatId, "chatId");
      await this.chats.assertMember(principal, command.chatId);
      await client.join(this.room(principal.tenantId, command.chatId));
      return { ok: true, data: { chatId: command.chatId } };
    } catch (error) {
      return this.errorResponse(error);
    }
  }

  @SubscribeMessage(CLIENT_EVENTS.CHAT_LEAVE)
  async leave(
    @ConnectedSocket() client: Socket,
    @MessageBody() command: ChatRoomCommand,
  ): Promise<SocketAck<{ chatId: string }>> {
    try {
      const principal = this.principal(client);
      const limits = await this.tenantLimits.get(principal.tenantId);
      await this.enforceRateLimit(
        principal,
        "leave",
        limits.socketRoomChangesPerMinute,
        60,
      );
      this.requireUuid(command?.chatId, "chatId");
      await client.leave(this.room(principal.tenantId, command.chatId));
      return { ok: true, data: { chatId: command.chatId } };
    } catch (error) {
      return this.errorResponse(error);
    }
  }

  @SubscribeMessage(CLIENT_EVENTS.MESSAGE_SEND)
  async sendMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody() command: SendMessageCommand,
  ): Promise<SocketAck<MessageView>> {
    try {
      const principal = this.principal(client);
      const limits = await this.tenantLimits.get(principal.tenantId);
      await this.enforceRateLimit(
        principal,
        "message-send",
        limits.socketMessagesPerMinute,
        60,
      );
      this.requireUuid(command?.chatId, "chatId");
      this.requireUuid(command?.clientMessageId, "clientMessageId");
      if (command.replyToMessageId !== undefined) {
        this.requireUuid(command.replyToMessageId, "replyToMessageId");
      }
      const message = await this.withInFlight(
        client,
        limits.socketMaxInFlight,
        () =>
          this.chats.sendMessage(
            principal,
            command.chatId,
            command,
          ),
      );
      return { ok: true, data: message };
    } catch (error) {
      return this.errorResponse(error);
    }
  }

  @SubscribeMessage(CLIENT_EVENTS.MESSAGE_READ)
  async markRead(
    @ConnectedSocket() client: Socket,
    @MessageBody() command: MessageReadCommand,
  ): Promise<SocketAck<{ messageId: string }>> {
    try {
      const principal = this.principal(client);
      const limits = await this.tenantLimits.get(principal.tenantId);
      await this.enforceRateLimit(
        principal,
        "message-read",
        limits.socketReadsPerMinute,
        60,
      );
      this.requireUuid(command?.chatId, "chatId");
      this.requireUuid(command?.messageId, "messageId");
      await this.withInFlight(
        client,
        limits.socketMaxInFlight,
        () =>
          this.chats.markRead(
            principal,
            command.chatId,
            command.messageId,
          ),
      );
      return { ok: true, data: { messageId: command.messageId } };
    } catch (error) {
      return this.errorResponse(error);
    }
  }

  @SubscribeMessage(CLIENT_EVENTS.TYPING_START)
  async typingStart(
    @ConnectedSocket() client: Socket,
    @MessageBody() command: TypingCommand,
  ): Promise<SocketAck<{ chatId: string }>> {
    return this.typing(client, command, true);
  }

  @SubscribeMessage(CLIENT_EVENTS.TYPING_STOP)
  async typingStop(
    @ConnectedSocket() client: Socket,
    @MessageBody() command: TypingCommand,
  ): Promise<SocketAck<{ chatId: string }>> {
    return this.typing(client, command, false);
  }

  @OnEvent(INTERNAL_CHAT_EVENTS.MESSAGE_CREATED)
  broadcastCreated(event: InternalMessageCreatedEvent): void {
    this.server
      .to(this.room(event.message.tenantId, event.message.chatId))
      .emit(SERVER_EVENTS.MESSAGE_CREATED, event);
  }

  @OnEvent(INTERNAL_CHAT_EVENTS.MESSAGE_READ)
  broadcastRead(event: InternalMessageReadEvent): void {
    this.server
      .to(this.room(event.tenantId, event.chatId))
      .emit(SERVER_EVENTS.MESSAGE_READ, event);
  }

  private async typing(
    client: Socket,
    command: TypingCommand,
    isTyping: boolean,
  ): Promise<SocketAck<{ chatId: string }>> {
    try {
      const principal = this.principal(client);
      const limits = await this.tenantLimits.get(principal.tenantId);
      await this.enforceRateLimit(
        principal,
        "typing",
        limits.typingEventsPerTenSeconds,
        10,
      );
      this.requireUuid(command?.chatId, "chatId");
      await this.chats.assertMember(principal, command.chatId);
      const event: TypingChangedEvent = {
        chatId: command.chatId,
        userId: principal.userId,
        isTyping,
      };
      client
        .to(this.room(principal.tenantId, command.chatId))
        .emit(SERVER_EVENTS.TYPING_CHANGED, event);
      return { ok: true, data: { chatId: command.chatId } };
    } catch (error) {
      return this.errorResponse(error);
    }
  }

  private async authenticate(client: Socket): Promise<{
    principal: AuthPrincipal;
    expiresAtMs: number;
  }> {
    const authToken =
      typeof client.handshake.auth?.token === "string"
        ? client.handshake.auth.token
        : undefined;
    const authorization = client.handshake.headers.authorization;
    const bearerToken =
      typeof authorization === "string" &&
      authorization.startsWith("Bearer ")
        ? authorization.slice(7)
        : undefined;
    const token = authToken ?? bearerToken;
    if (!token) {
      throw new UnauthorizedException("Access token required");
    }

    const payload = await this.jwt.verifyAsync<AccessTokenClaims>(token, {
      secret: this.config.getOrThrow<string>("JWT_ACCESS_SECRET"),
      issuer: this.config.getOrThrow<string>("JWT_ISSUER"),
      audience: this.config.getOrThrow<string>("JWT_AUDIENCE"),
      algorithms: ["HS256"],
    });
    if (
      payload.type !== "access" ||
      !payload.sub ||
      !payload.tid ||
      !payload.sid ||
      !payload.exp
    ) {
      throw new UnauthorizedException("Invalid access token");
    }

    const user = await this.prisma.user.findFirst({
      where: {
        id: payload.sub,
        tenantId: payload.tid,
        status: "ACTIVE",
        tenant: { status: "ACTIVE" },
      },
      select: {
        id: true,
        tenantId: true,
        tokenVersion: true,
        roles: true,
      },
    });
    // Preview rooms do not revalidate membership on broadcast after removal.
    if (!user || user.roles.includes("CUSTOMER") || user.tokenVersion !== payload.ver) {
      throw new UnauthorizedException("Session has been revoked");
    }
    return {
      principal: {
        userId: user.id,
        tenantId: user.tenantId,
        sessionId: payload.sid,
        roles: user.roles as UserRole[],
      },
      expiresAtMs: payload.exp * 1000,
    };
  }

  private principal(client: Socket): AuthPrincipal {
    const principal = client.data.principal as AuthPrincipal | undefined;
    if (!principal) {
      throw new UnauthorizedException("Socket is not authenticated");
    }
    return principal;
  }

  private room(tenantId: string, chatId: string): string {
    return `tenant:${tenantId}:chat:${chatId}`;
  }

  private async enforceRateLimit(
    principal: AuthPrincipal,
    event: string,
    max: number,
    windowSeconds: number,
  ): Promise<void> {
    const result = await this.redis.consumeFixedWindow(
      `rate-limit:socket:${principal.tenantId}:${principal.userId}:${event}`,
      max,
      windowSeconds,
    );
    if (!result.allowed) {
      throw new HttpException(
        {
          code: "RATE_LIMITED",
          message: "Too many realtime events",
          retryAfterSeconds: result.retryAfterSeconds,
        },
        429,
      );
    }
  }

  private async withInFlight<T>(
    client: Socket,
    maxInFlight: number,
    operation: () => Promise<T>,
  ): Promise<T> {
    const current =
      typeof client.data.inFlight === "number" ? client.data.inFlight : 0;
    if (current >= maxInFlight) {
      throw new HttpException(
        {
          code: "SOCKET_BACKPRESSURE",
          message: "Too many realtime operations are in flight",
          retryAfterSeconds: 1,
        },
        429,
      );
    }
    client.data.inFlight = current + 1;
    try {
      return await operation();
    } finally {
      client.data.inFlight = Math.max(
        0,
        Number(client.data.inFlight ?? 1) - 1,
      );
    }
  }

  private requireUuid(value: unknown, field: string): asserts value is string {
    if (
      typeof value !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value,
      )
    ) {
      throw new HttpException(`${field} must be a UUID`, 400);
    }
  }

  private errorResponse(error: unknown): {
    ok: false;
    error: {
      code: string;
      message: string;
      retryAfterSeconds?: number;
    };
  } {
    const status = error instanceof HttpException ? error.getStatus() : 500;
    const response =
      error instanceof HttpException ? error.getResponse() : undefined;
    const responseBody =
      response && typeof response === "object"
        ? (response as Record<string, unknown>)
        : undefined;
    const code =
      typeof responseBody?.code === "string"
        ? responseBody.code
        :
      status === 401
        ? "UNAUTHORIZED"
        : status === 403
          ? "FORBIDDEN"
          : status === 429
            ? "RATE_LIMITED"
          : status === 404
            ? "NOT_FOUND"
            : status < 500
              ? "BAD_REQUEST"
              : "INTERNAL_ERROR";
    const responseMessage = responseBody?.message;
    const message =
      typeof responseMessage === "string"
        ? responseMessage
        : error instanceof Error
          ? error.message
          : "Unexpected server error";
    if (status >= 500) {
      this.logger.error(message);
    }
    const retryAfterSeconds = responseBody?.retryAfterSeconds;
    return {
      ok: false,
      error: {
        code,
        message: status >= 500 ? "Unexpected server error" : message,
        ...(typeof retryAfterSeconds === "number"
          ? { retryAfterSeconds }
          : {}),
      },
    };
  }
}
