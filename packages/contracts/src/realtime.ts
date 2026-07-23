import type { MessageView, SendMessageRequest } from "./chat.js";

export const CLIENT_EVENTS = {
  CHAT_JOIN: "chat:join",
  CHAT_LEAVE: "chat:leave",
  MESSAGE_SEND: "message:send",
  MESSAGE_READ: "message:read",
  TYPING_START: "typing:start",
  TYPING_STOP: "typing:stop",
} as const;

export const SERVER_EVENTS = {
  READY: "connection:ready",
  MESSAGE_CREATED: "message:created",
  MESSAGE_READ: "message:read",
  TYPING_CHANGED: "typing:changed",
  ERROR: "server:error",
} as const;

export interface ChatRoomCommand {
  chatId: string;
}

export interface SendMessageCommand extends SendMessageRequest {
  chatId: string;
}

export interface MessageReadCommand {
  chatId: string;
  messageId: string;
}

export interface TypingCommand {
  chatId: string;
}

export type SocketAck<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: {
        code: string;
        message: string;
        retryAfterSeconds?: number;
      };
    };

export interface ConnectionReadyEvent {
  userId: string;
  tenantId: string;
  serverTime: string;
}

export interface MessageCreatedEvent {
  message: MessageView;
}

export interface MessageReadEvent {
  tenantId: string;
  chatId: string;
  messageId: string;
  userId: string;
  readAt: string;
}

export interface TypingChangedEvent {
  chatId: string;
  userId: string;
  isTyping: boolean;
}
