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
  "VIDEO",
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export const MESSAGE_REACTION_EMOJIS = [
  "👍",
  "❤️",
  "🔥",
  "🎉",
  "👏",
  "💡",
  "✅",
  "👀",
  "👌",
] as const;
export type MessageReactionEmoji = (typeof MESSAGE_REACTION_EMOJIS)[number];

export interface MessageReactionView {
  emoji: string;
  count: number;
  mine: boolean;
}

export interface ToggleMessageReactionRequest {
  emoji: MessageReactionEmoji;
  clientNonce?: string;
}

export interface ToggleMessageReactionResponse {
  conversationId: string;
  messageId: string;
  reactions: MessageReactionView[];
  changed: boolean;
  active: boolean;
  deduplicated: boolean;
  outboxEventId: string | null;
}

export const MESSAGE_REPORT_REASONS = [
  "spam",
  "harassment",
  "sensitive",
  "data_leak",
  "other",
] as const;
export type MessageReportReason = (typeof MESSAGE_REPORT_REASONS)[number];

export const MESSAGE_REPORT_STATUSES = [
  "open",
  "reviewing",
  "resolved",
  "dismissed",
] as const;
export type MessageReportStatus = (typeof MESSAGE_REPORT_STATUSES)[number];

export interface ReportMessageRequest {
  reason: MessageReportReason;
  details?: string | null;
  clientNonce?: string | null;
}

export interface MessageReportView {
  id: string;
  conversationId: string;
  messageId: string;
  reporterId: string;
  reason: MessageReportReason;
  details: string | null;
  status: MessageReportStatus;
  resolution: string | null;
  reviewedBy: string | null;
  clientNonce: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface ReportMessageResponse {
  report: MessageReportView;
  deduplicated: boolean;
}

export interface AdminReportView {
  id: string;
  reason: MessageReportReason;
  details: string | null;
  status: MessageReportStatus;
  resolution: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  message: {
    id: string;
    body: string;
    conversationId: string;
    senderId: string | null;
    createdAt: string;
  };
  reporter: {
    id: string;
    displayName: string;
    email: string;
  };
}

export interface ListAdminReportsQuery {
  status?: MessageReportStatus;
  reason?: MessageReportReason;
  cursor?: string;
  limit?: number;
}

export interface ListAdminReportsResponse {
  reports: AdminReportView[];
  cursor: string | null;
}

export type AdminReportReviewStatus = Exclude<MessageReportStatus, "open">;

export interface UpdateAdminReportRequest {
  status: AdminReportReviewStatus;
  resolution?: string | null;
}

export interface UpdateAdminReportResponse {
  report: AdminReportView;
}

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
  type: "GROUP" | "DIRECT" | "CHANNEL" | "CLIENT";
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

export interface ReplacePinnedConversationsRequest {
  conversationIds: string[];
}

export interface PinnedConversationsResponse {
  pinnedConversationIds: string[];
}

export type ConversationNotificationMode = "all" | "mentions" | "muted";

export interface ConversationNotificationPreferences {
  conversationId: string;
  mode: ConversationNotificationMode;
  callNotifications: boolean;
  mutedUntil: string | null;
  updatedAt: string | null;
}

export interface UpdateConversationNotificationPreferencesRequest {
  mode?: ConversationNotificationMode;
  callNotifications?: boolean;
  mutedUntil?: string | null;
}

export interface ConversationNotificationPreferencesResponse {
  preferences: ConversationNotificationPreferences;
}

export interface ConversationPin {
  id: string;
  body: string;
  sender: { displayName: string };
  kind: MessageKind;
  createdAt: string;
  pinnedAt: string;
}

export interface ConversationPinResponse {
  conversationId: string;
  pin: ConversationPin | null;
}

export interface PinConversationMessageRequest {
  messageId: string;
}

export interface CrmEntityLink {
  provider: string;
  entityType: "LEAD" | "DEAL" | "CONTACT" | "COMPANY" | "CASE";
  externalId: string;
}

export interface MessageReplyView {
  id: string;
  senderId: string | null;
  kind: MessageKind;
  text: string | null;
  deletedAt: string | null;
}

export interface MediaView {
  id: string;
  conversationId: string;
  url: string;
  purpose: "attachment" | "voice" | "video-message";
  fileName: string;
  size: number;
  mimeType: string;
  durationMs: number | null;
  createdAt: string;
}

export interface MessageView {
  media?: MediaView;
  id: string;
  tenantId: string;
  chatId: string;
  senderId: string | null;
  clientMessageId: string | null;
  kind: MessageKind;
  text: string | null;
  replyToMessageId: string | null;
  replyTo?: MessageReplyView | null;
  forwardedFromMessageId: string | null;
  metadata: Record<string, unknown>;
  reactions: MessageReactionView[];
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
}

export interface SendMessageRequest {
  copyMedia?: boolean;
  mediaId?: string;
  clientMessageId: string;
  kind?: MessageKind;
  text?: string;
  replyToMessageId?: string;
  forwardedFromMessageId?: string;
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
