import type { ChatScope, ChatType } from "./chat.js";

export interface AdminChatListItem {
  id: string;
  title: string | null;
  type: ChatType;
  scope: ChatScope;
  memberCount: number;
  messageCount: number;
  lastMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminChatList {
  chats: AdminChatListItem[];
  cursor: string | null;
}
