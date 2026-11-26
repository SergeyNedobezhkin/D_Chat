import type { CrmEntityLink, MessageView } from "./chat.js";

export const DOMAIN_EVENT_TYPES = {
  CHAT_CREATED: "chat.created.v1",
  MESSAGE_CREATED: "chat.message.created.v1",
  MESSAGE_READ: "chat.message.read.v1",
  MESSAGE_REACTION_ADDED: "chat.message.reaction.added.v1",
  MESSAGE_REACTION_REMOVED: "chat.message.reaction.removed.v1",
  CRM_TASK_REQUESTED: "crm.task.requested.v1",
} as const;

export type DomainEventType =
  (typeof DOMAIN_EVENT_TYPES)[keyof typeof DOMAIN_EVENT_TYPES];

export interface DomainEventEnvelope<
  TType extends DomainEventType = DomainEventType,
  TPayload = Record<string, unknown>,
> {
  id: string;
  type: TType;
  schemaVersion: 1;
  tenantId: string;
  aggregateType: "chat" | "message" | "crm-task";
  aggregateId: string;
  occurredAt: string;
  actorId: string | null;
  correlationId: string;
  causationId: string | null;
  payload: TPayload;
}

export interface ChatCreatedPayload {
  chatId: string;
  title: string | null;
  scope: "INTERNAL" | "EXTERNAL";
  crmLink: CrmEntityLink | null;
}

export interface MessageCreatedPayload {
  message: MessageView;
  crmLink: CrmEntityLink | null;
  contentIncluded: boolean;
}

export interface MessageReadPayload {
  chatId: string;
  messageId: string;
  readerId: string;
  readAt: string;
}

export interface MessageReactionPayload {
  chatId: string;
  messageId: string;
  actorId: string;
  emoji: string;
  active: boolean;
}

export interface CrmTaskRequestedPayload {
  chatId: string;
  sourceMessageId: string;
  title: string;
  assigneeExternalId: string | null;
  dueAt: string | null;
  crmLink: CrmEntityLink;
}

export interface DomainEventPayloadMap {
  "chat.created.v1": ChatCreatedPayload;
  "chat.message.created.v1": MessageCreatedPayload;
  "chat.message.read.v1": MessageReadPayload;
  "chat.message.reaction.added.v1": MessageReactionPayload;
  "chat.message.reaction.removed.v1": MessageReactionPayload;
  "crm.task.requested.v1": CrmTaskRequestedPayload;
}

export type TypedDomainEvent<T extends DomainEventType> =
  DomainEventEnvelope<T, DomainEventPayloadMap[T]>;

export const WEBHOOK_HEADERS = {
  EVENT_ID: "x-dchat-event-id",
  EVENT_TYPE: "x-dchat-event-type",
  TIMESTAMP: "x-dchat-timestamp",
  SIGNATURE: "x-dchat-signature-sha256",
} as const;
