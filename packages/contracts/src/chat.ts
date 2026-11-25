export const CHAT_TYPES = ["DIRECT", "GROUP", "CHANNEL", "CLIENT"] as const;
export type ChatType = (typeof CHAT_TYPES)[number];

export const CHAT_SCOPES = ["INTERNAL", "EXTERNAL"] as const;
export type ChatScope = (typeof CHAT_SCOPES)[number];

export const MESSAGE_KINDS = [
  "TEXT",
  "SYSTEM",
  "FILE",
  "IMAGE",
  "VOICE",
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export interface ChatParticipant {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  role: "OWNER" | "ADMIN" | "MEMBER" | "GUEST";
  canPost: boolean;
}

export interface ChatSummary {
  id: string;
  tenantId: string;
  type: ChatType;
  scope: ChatScope;
  title: string | null;
  avatarUrl: string | null;
  unreadCount: number;
  lastMessage: MessageView | null;
  participants: ChatParticipant[];
  participantCount?: number;
  participantsTruncated?: boolean;
  crmLink: CrmEntityLink | null;
  updatedAt: string;
}

export interface CreateChatRequest {
  clientNonce: string;
  type: "GROUP" | "DIRECT" | "CHANNEL";
  title: string;
  memberIds?: string[];
}

export interface CreateChatResponse {
  chat: ChatSummary;
  deduplicated: boolean;
}

export interface AddChatMemberRequest {
  userId: string;
}

export interface AddChatMemberResponse {
  chat: ChatSummary;
  member: ChatParticipant;
  deduplicated: boolean;
}

export interface RemoveChatMemberResponse {
  chat: ChatSummary;
  removed: true;
}

export interface DeleteChatResponse {
  chatId: string;
  deleted: true;
}

export interface CrmEntityLink {
  provider: string;
  entityType: "LEAD" | "DEAL" | "CONTACT" | "COMPANY" | "CASE";
  externalId: string;
}

export interface MessageView {
  id: string;
  tenantId: string;
  chatId: string;
  senderId: string | null;
  clientMessageId: string | null;
  kind: MessageKind;
  text: string | null;
  replyToMessageId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
}

export interface SendMessageRequest {
  clientMessageId: string;
  kind?: MessageKind;
  text?: string;
  replyToMessageId?: string;
  metadata?: Record<string, unknown>;
}

export interface ListMessagesQuery {
  cursor?: string;
  limit?: number;
}

export interface ListChatsQuery {
  cursor?: string;
  limit?: number;
}

export interface TenantLimits {
  messageMaxCharacters: number;
  pageMaxItems: number;
  socketMessagesPerMinute: number;
  socketReadsPerMinute: number;
  socketRoomChangesPerMinute: number;
  typingEventsPerTenSeconds: number;
  socketMaxInFlight: number;
  outboxMaxBacklog: number;
}

export type UpdateTenantLimitsRequest = Partial<TenantLimits>;
