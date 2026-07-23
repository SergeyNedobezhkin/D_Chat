import type {
  MessageCreatedEvent,
  MessageReadEvent,
} from "@d-chat/contracts";

export const INTERNAL_CHAT_EVENTS = {
  MESSAGE_CREATED: "internal.chat.message-created",
  MESSAGE_READ: "internal.chat.message-read",
} as const;

export type InternalMessageCreatedEvent = MessageCreatedEvent;
export type InternalMessageReadEvent = MessageReadEvent;
