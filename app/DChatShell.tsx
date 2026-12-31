"use client";

import { MediaContext, PrivateMedia } from "./PrivateMedia";

import Image from "next/image";
import {
  Archive,
  ArrowLeft,
  Bell,
  Check,
  CheckCheck,
  ChevronRight,
  CirclePlus,
  Clock3,
  Copy,
  Download,
  ExternalLink,
  Flag,
  FileText,
  Forward,
  Expand,
  Info,
  Link2,
  LockKeyhole,
  Mail,
  MessageCircleMore,
  Mic,
  MicOff,
  MonitorUp,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Pause,
  Phone,
  PhoneOff,
  Pin,
  PinOff,
  Play,
  Reply,
  Search,
  Send,
  Settings2,
  SlidersHorizontal,
  ShieldCheck,
  Smile,
  SmilePlus,
  Sparkles,
  Sticker,
  Trash2,
  UserPlus,
  CircleUserRound,
  Users,
  Video,
  VideoOff,
  Volume2,
  Wifi,
  X,
} from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ProfileSettingsDialog,
  type ProfileModel,
} from "./ProfileSettingsDialog";
import { CallHistoryPanel } from "./CallHistoryPanel";
import {
  PinnedChatsBar,
  type PinnedChatSummary,
} from "./PinnedChatsBar";
import { ContactProfileDialog } from "./ContactProfileDialog";
import contactDirectoryStyles from "./ContactDirectoryControls.module.css";
import newChatStyles from "./NewChatDialog.module.css";
import { startRealtime,labels,type Phase } from "./realtime-client";
import { mergeHistory, ReadProgress, recover } from "./realtime-state";
import { isFollowingMessages } from "./message-scroll-state";
import { useMessageScroll } from "./useMessageScroll";
import type { BackendAdapter } from "./backend";

type Contour = "internal" | "external";
type ChatFilter = "all" | "unread" | "groups";
type ComposerPickerTab = "emoji" | "stickers";
type StickerCategory = "recent" | "work" | "emotion" | "status" | "seasonal";

type DChatSticker = {
  id: string;
  emoji: string;
  label: string;
  art: string;
  category: Exclude<StickerCategory, "recent">;
  tone: "violet" | "mint" | "rose" | "amber" | "blue";
};

type Conversation = {
  latestAt?: string | null;
  latestId?:string|null;
  id: string;
  title: string;
  initials: string;
  color: string;
  preview: string;
  time: string;
  unread: number;
  contour: Contour;
  kind: "group" | "direct" | "channel";
  apiKind?: "direct" | "group" | "channel" | "customer";
  roomType: "chat" | "meeting";
  source?: "demo" | "api";
  online?: boolean;
  muted?: boolean;
  verified?: boolean;
  securityLevel?: "standard" | "confidential" | "restricted";
  canPost?: boolean;
  memberRole?: ApiConversationMember["conversationRole"];
  crm?: { entityType: string; entityId: string } | null;
  members?: ApiConversationMember[];
  avatarUrl?: string | null;
  presenceState?: ApiUser["presenceState"];
  statusEmoji?: string | null;
  accentColor?: ApiUser["accentColor"];
  profileBadge?: ApiUser["profileBadge"];
};

type Message = {
  createdAt?:string;
  clientMessageId?:string|null;
  id: string;
  author: string;
  initials: string;
  color: string;
  text: string;
  time: string;
  own?: boolean;
  system?: boolean;
  attachment?: {
    id?: string;
    url?: string;
    name: string;
    meta: string;
    kind: "pdf" | "doc" | "image" | "video" | "audio" | "file";
    mimeType?: string;
    size?: number;
  };
  reactions?: Array<{ emoji: string; count: number; mine?: boolean }>;
  status?: "pending" | "sent" | "read" | "failed";
  recordStatus?: "visible" | "edited" | "deleted" | "redacted";
  sticker?: Pick<DChatSticker, "id" | "emoji" | "label" | "art" | "tone">;
  replyTo?: {
    id: string;
    author: string;
    text: string;
  };
  forwardedFrom?: {
    id?: string;
    author?: string;
    text?: string;
  };
  media?: {
    id?: string;
    kind: "voice" | "video";
    url: string;
    mimeType?: string;
    durationMs?: number;
  };
  avatarUrl?: string | null;
  presenceState?: ApiUser["presenceState"];
  accentColor?: ApiUser["accentColor"];
};

type ApiUser = {
  id: string;
  displayName: string;
  email?: string;
  avatarUrl?: string | null;
  role?: string;
  roles?: string[];
  isAdmin?: boolean;
  accountType?: string;
  status?: string;
  lastSeenAt?: string | null;
  jobTitle?: string | null;
  bio?: string | null;
  presenceState?: "available" | "focus" | "away" | "dnd";
  statusEmoji?: string | null;
  statusText?: string | null;
  statusExpiresAt?: string | null;
  accentColor?: "sapphire" | "emerald" | "amethyst" | "coral" | "champagne";
  profileBadge?: "none" | "expert" | "leader" | "creator" | "trusted";
  isContact?: boolean;
};

type ApiMessage = {
  clientMessageId?:string|null;
  id: string;
  conversationId: string;
  kind: "text" | "system" | "file" | "voice" | "video";
  body: string;
  status: "visible" | "edited" | "deleted" | "redacted";
  createdAt: string;
  sender: ApiUser;
  deliveryStatus: "sent" | "delivered" | "read";
  reactions?: Array<{ emoji: string; count: number; mine: boolean }>;
  replyTo?: {
    id: string;
    body: string;
    sender: ApiUser;
  } | null;
  replyToId?: string | null;
  forwardedFrom?: {
    id?: string;
    body?: string;
    sender?: ApiUser;
  } | null;
  forwardedFromId?: string | null;
  media?: {
    id: string;
    url: string;
    fileName?: string;
    mimeType?: string;
    size?: number;
    purpose?: "voice" | "video-message" | "attachment";
    durationMs?: number;
  } | null;
};

type ApiConversationMember = ApiUser & {
  conversationRole: "owner" | "admin" | "member" | "guest";
  canPost: boolean;
};

type ApiConversation = {
  latestId?:string|null;
  id: string;
  kind: "direct" | "group" | "channel" | "customer";
  scope?: "INTERNAL" | "EXTERNAL";
  roomType?: "chat" | "meeting";
  title: string;
  avatarUrl?: string | null;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unreadCount: number;
  securityLevel?: "standard" | "confidential" | "restricted";
  memberRole: ApiConversationMember["conversationRole"];
  canPost: boolean;
  crm: { entityType: string; entityId: string } | null;
  members: ApiConversationMember[];
};

type ApiWorkspace = {
  viewer: ApiUser;
  conversations: ApiConversation[];
  messagesByConversation: Record<string, ApiMessage[]>;
  featureFlags?: Record<string, boolean>;
  profile?: ProfileModel;
  pinnedConversationIds?: string[];
  cursor?: string | null;
  conversationPage?: {
    limit: number;
    hasMore: boolean;
    cursor?: string | null;
    previewMessageLimit: number;
    memberPreviewLimit: number;
    previewedConversationIds: string[];
  };
};

type WorkspaceLoadError = {
  kind: "signed-out" | "access" | "unavailable";
  title: string;
  message: string;
};

type ApiCall = {
  id: string;
  conversationId: string;
  mode: "audio" | "video";
  status: "ringing" | "active" | "ended" | "expired";
  createdBy: string;
  createdAt: string;
  joinedAt: string | null;
  endedAt: string | null;
  expiresAt: string;
};

type ApiCallParticipant = {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  state: "invited" | "joined" | "left";
  joinedAt: string | null;
  leftAt: string | null;
};

type ApiCallBundle = {
  call: ApiCall;
  participants: ApiCallParticipant[];
  iceConfig?: RTCConfiguration;
  cursor?: string | null;
};

type ApiCallEvent = {
  id: string;
  type:
    | "call.started"
    | "participant.joined"
    | "call.ended"
    | "signal.offer"
    | "signal.answer"
    | "signal.ice";
  fromUserId: string | null;
  toUserId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
};

type PendingMedia = {
  conversationId: string;
  kind: "voice" | "video";
  blob: Blob;
  url: string;
  durationMs: number;
  mimeType: string;
  clientNonce: string;
  upload?: {
    id: string;
    url: string;
    mimeType: string;
  };
};

type PendingAttachment = {
  conversationId: string;
  file: File;
  originalFile: File;
  compressedFile?: File;
  sendMode: "compressed" | "original";
};

type ConversationPin = {
  id: string;
  body: string;
  sender: {
    displayName: string;
  };
  kind: "text" | "file" | "voice" | "video" | "system";
  createdAt: string;
  pinnedAt: string;
};

type ConversationMediaResource = {
  id: string;
  conversationId: string;
  url: string;
  fileName: string;
  mimeType: string;
  size: number;
  purpose: "voice" | "video-message" | "attachment";
  durationMs: number | null;
  createdAt: string;
  messageId: string;
  messageBody: string;
  senderName: string;
  messageCreatedAt: string;
};

type ConversationLinkResource = {
  messageId: string;
  url: string;
  host: string;
  messageBody: string;
  senderName: string;
  createdAt: string;
};

type CreatedInvitation = {
  email: string;
  inviteUrl: string;
  role?: "EMPLOYEE" | "CUSTOMER";
};

type MessageMenuState = {
  messageId: string;
  x: number;
  y: number;
};

type ReportReason =
  | "spam"
  | "harassment"
  | "sensitive"
  | "data_leak"
  | "other";

const emptyWorkspaceConversation: Conversation = {
  id: "empty-workspace",
  title: "DChat",
  initials: "D",
  color: "blue",
  preview: "Создайте первый чат",
  time: "",
  unread: 0,
  contour: "internal",
  kind: "group",
  roomType: "chat",
  source: "api",
  securityLevel: "standard",
  canPost: false,
  members: [],
};

const conversationRoleLabel: Record<
  ApiConversationMember["conversationRole"],
  string
> = {
  owner: "Владелец",
  admin: "Администратор",
  member: "Участник",
  guest: "Участник",
};

const avatarColors = ["blue", "mint", "rose", "violet", "amber", "slate"];

const LEFT_PANEL_PREFERENCE = "dchat.ui.left-panel";
const RIGHT_PANEL_PREFERENCE = "dchat.ui.right-panel";
const RECENT_STICKERS_PREFERENCE = "dchat.stickers.recent";
const STICKER_MESSAGE_PREFIX = "__DCHAT_STICKER_V1__";

const stickerCategories: Array<{
  id: StickerCategory;
  label: string;
  icon: string;
}> = [
  { id: "recent", label: "Недавние", icon: "🕘" },
  { id: "work", label: "Работа", icon: "💼" },
  { id: "emotion", label: "Эмоции", icon: "✨" },
  { id: "status", label: "Статусы", icon: "✅" },
  { id: "seasonal", label: "События", icon: "🎉" },
];

const dchatStickers: DChatSticker[] = [
  { id: "deal", emoji: "🤝", label: "Договорились", art: "/stickers/deal.png", category: "work", tone: "blue" },
  { id: "focus", emoji: "🎯", label: "В фокусе", art: "/stickers/focus.png", category: "work", tone: "violet" },
  { id: "launch", emoji: "🚀", label: "Запускаем", art: "/stickers/launch.png", category: "work", tone: "mint" },
  { id: "thinking", emoji: "🧠", label: "Обдумаю", art: "/stickers/thinking.png", category: "work", tone: "amber" },
  { id: "coffee", emoji: "☕", label: "На кофе", art: "/stickers/coffee.png", category: "emotion", tone: "rose" },
  { id: "support", emoji: "🫶", label: "Поддерживаю", art: "/stickers/support.png", category: "emotion", tone: "blue" },
  { id: "done", emoji: "✅", label: "Готово", art: "/stickers/done.png", category: "status", tone: "mint" },
  { id: "approved", emoji: "👍", label: "Согласовано", art: "/stickers/approved.png", category: "status", tone: "blue" },
  { id: "review", emoji: "👀", label: "Смотрю", art: "/stickers/review.png", category: "status", tone: "violet" },
  { id: "blocked", emoji: "🛑", label: "Есть блокер", art: "/stickers/blocked.png", category: "status", tone: "rose" },
  { id: "trophy", emoji: "🏆", label: "Победа", art: "/stickers/trophy.png", category: "seasonal", tone: "amber" },
  { id: "weekend", emoji: "🌴", label: "На выходные", art: "/stickers/weekend.png", category: "seasonal", tone: "mint" },
];

const emojiGroups = [
  {
    id: "recent",
    label: "Частые",
    icon: "🕘",
    emojis: ["👍", "❤️", "🔥", "🎉", "😂", "🙏", "👏", "🤝"],
  },
  {
    id: "people",
    label: "Эмоции",
    icon: "😀",
    emojis: ["😀", "😃", "😄", "😁", "😊", "😍", "🤩", "😎", "🥹", "😅", "😂", "😉", "🤔", "🫡", "🙌", "🫶"],
  },
  {
    id: "work",
    label: "Работа",
    icon: "💼",
    emojis: ["✅", "📌", "📎", "📅", "📊", "💡", "🎯", "🚀", "⚡", "🔒", "🛡️", "🔔", "📝", "💻", "📣", "🏆"],
  },
  {
    id: "objects",
    label: "Объекты",
    icon: "✨",
    emojis: ["☕", "🎁", "🎂", "🌟", "💜", "💚", "💙", "🧡", "🌴", "🎆", "🧩", "🧠", "⏳", "👀", "🤝", "🥳"],
  },
] as const;

function serializeSticker(sticker: DChatSticker): string {
  return `${STICKER_MESSAGE_PREFIX}${encodeURIComponent(
    JSON.stringify({ id: sticker.id, emoji: sticker.emoji, label: sticker.label }),
  )}`;
}

function parseSticker(
  value: string,
): Pick<DChatSticker, "id" | "emoji" | "label" | "art" | "tone"> | undefined {
  if (!value.startsWith(STICKER_MESSAGE_PREFIX)) return undefined;
  try {
    const parsed = JSON.parse(
      decodeURIComponent(value.slice(STICKER_MESSAGE_PREFIX.length)),
    ) as { id?: unknown; emoji?: unknown; label?: unknown };
    if (
      typeof parsed.id !== "string" ||
      typeof parsed.emoji !== "string" ||
      typeof parsed.label !== "string" ||
      parsed.id.length > 64 ||
      parsed.emoji.length > 16 ||
      parsed.label.length > 80
    ) {
      return undefined;
    }
    const knownSticker = dchatStickers.find((sticker) => sticker.id === parsed.id);
    return {
      id: parsed.id,
      emoji: parsed.emoji,
      label: parsed.label,
      art: knownSticker?.art ?? "",
      tone: knownSticker?.tone ?? "blue",
    };
  } catch {
    return undefined;
  }
}

function initialsFor(value: string): string {
  return (
    value
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toLocaleUpperCase("ru") || "D"
  );
}

function colorFor(value: string): string {
  const hash = [...value].reduce(
    (result, character) => result + character.codePointAt(0)!,
    0,
  );
  return avatarColors[hash % avatarColors.length] ?? "blue";
}

function formatMessageTime(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return new Intl.DateTimeFormat("ru", {
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  }
  return new Intl.DateTimeFormat("ru", {
    day: "2-digit",
    month: "short",
  }).format(date);
}

function formatDuration(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1) return "—";
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  const megabytes = bytes / 1024 / 1024;
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} МБ`;
}

function attachmentKind(
  mimeType = "",
): NonNullable<Message["attachment"]>["kind"] {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType.includes("word") || mimeType === "application/msword") {
    return "doc";
  }
  return "file";
}

function normalizedUploadFile(file: File): File {
  if (file.type) return file;
  const extension = file.name.split(".").at(-1)?.toLocaleLowerCase("en") ?? "";
  const inferredMimeType: Record<string, string> = {
    csv: "text/csv",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    gif: "image/gif",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    mp3: "audio/mpeg",
    mp4: "video/mp4",
    pdf: "application/pdf",
    png: "image/png",
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    txt: "text/plain",
    webm: "video/webm",
    webp: "image/webp",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  };
  const mimeType = inferredMimeType[extension];
  return mimeType
    ? new File([file], file.name, {
        type: mimeType,
        lastModified: file.lastModified,
      })
    : file;
}

async function compressedChatImage(file: File): Promise<File | undefined> {
  if (!file.type.startsWith("image/") || /image\/(gif|svg\+xml)/i.test(file.type)) {
    return undefined;
  }
  const bitmap = await createImageBitmap(file);
  try {
    const maxSide = 1920;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) return undefined;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.82),
    );
    if (!blob || blob.size >= file.size) return undefined;
    const baseName = file.name.replace(/\.[^.]+$/u, "") || "photo";
    return new File([blob], `${baseName}.jpg`, {
      type: "image/jpeg",
      lastModified: Date.now(),
    });
  } finally {
    bitmap.close();
  }
}

async function writeClipboardText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Some embedded browsers expose the API but deny it. Fall back to the
      // synchronous copy command while the user gesture is still active.
    }
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.inset = "-9999px auto auto -9999px";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  if (!copied) throw new Error("Clipboard access was rejected");
}

function preferredRecorderMime(kind: "voice" | "video"): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  if (typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  const candidates =
    kind === "video"
      ? [
          "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
          "video/mp4",
          "video/webm;codecs=vp8,opus",
          "video/webm;codecs=vp9,opus",
          "video/webm",
        ]
      : ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"];
  return candidates.find((value) => MediaRecorder.isTypeSupported(value));
}

function recorderFileExtension(
  mimeType: string,
  kind: "voice" | "video",
): string {
  const baseMimeType = mimeType.toLowerCase().split(";", 1)[0]?.trim();
  if (baseMimeType === "video/mp4") return "mp4";
  if (baseMimeType === "audio/mp4") return "m4a";
  if (baseMimeType === "video/quicktime") return "mov";
  if (baseMimeType === "audio/ogg") return "ogg";
  if (baseMimeType === "video/webm" || baseMimeType === "audio/webm") {
    return "webm";
  }
  return kind === "video" ? "webm" : "webm";
}

function uploadErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error) || !error.message.trim()) return fallback;
  if (/the request could not be completed/i.test(error.message)) return fallback;
  return error.message;
}

function mediaErrorTitle(error: string, hasPendingUpload: boolean): string {
  if (hasPendingUpload) return "Не удалось отправить";
  return /камер|микрофон|устройств|разрешени|media devices|notallowederror|notfounderror/iu.test(
    error,
  )
    ? "Проблема с устройством"
    : "Не удалось продолжить";
}

function mapApiMessage(message: ApiMessage, viewerId: string): Message {
  const sticker = parseSticker(message.body);
  const replyTo =
    message.replyTo?.id && message.replyTo.sender?.displayName
      ? {
          id: message.replyTo.id,
          author: message.replyTo.sender.displayName,
          text: message.replyTo.body,
        }
      : undefined;
  const forwardedFrom = message.forwardedFrom
    ? {
        id: message.forwardedFrom.id ?? message.forwardedFromId ?? undefined,
        author: message.forwardedFrom.sender?.displayName,
        text: message.forwardedFrom.body,
      }
    : message.forwardedFromId
      ? { id: message.forwardedFromId }
      : undefined;
  const media =
    message.media?.url && (message.kind === "voice" || message.kind === "video")
      ? {
          id: message.media.id,
          kind: message.kind,
          url: message.media.url,
          mimeType: message.media.mimeType,
          durationMs: message.media.durationMs,
        }
      : undefined;
  const attachment =
    message.kind === "file" && message.media?.url
      ? {
          id: message.media.id,
          url: message.media.url,
          name: message.media.fileName || message.body || "Вложение",
          meta: `${formatFileSize(message.media.size ?? 0)} · ${
            message.media.mimeType?.split("/").at(-1)?.toLocaleUpperCase("ru") ||
            "ФАЙЛ"
          }`,
          kind: attachmentKind(message.media.mimeType),
          mimeType: message.media.mimeType,
          size: message.media.size,
        }
      : undefined;
  return {
    id: message.id,
    createdAt:message.createdAt,
    clientMessageId:message.clientMessageId,
    author: message.sender.displayName,
    initials: initialsFor(message.sender.displayName),
    color: colorFor(message.sender.id),
    text: sticker?.label ?? message.body,
    sticker,
    time: formatMessageTime(message.createdAt),
    own: message.sender.id === viewerId,
    system: message.kind === "system",
    replyTo,
    forwardedFrom,
    media,
    attachment,
    avatarUrl: message.sender.avatarUrl,
    presenceState: message.sender.presenceState,
    accentColor: message.sender.accentColor,
    recordStatus: message.status,
    status:
      message.sender.id === viewerId
        ? message.deliveryStatus === "read"
          ? "read"
          : "sent"
        : undefined,
    reactions: message.reactions,
  };
}

function mapApiConversation(
  conversation: ApiConversation,
  viewerId: string,
): Conversation {
  const previewSticker = conversation.lastMessagePreview
    ? parseSticker(conversation.lastMessagePreview)
    : undefined;
  const directPeer =
    conversation.kind === "direct"
      ? conversation.members.find((member) => member.id !== viewerId)
      : undefined;
  return {
    id: conversation.id,
    latestId:conversation.latestId,
    latestAt: conversation.lastMessageAt,
    title: conversation.title,
    initials: initialsFor(conversation.title),
    color: colorFor(conversation.id),
    preview: previewSticker
      ? `Стикер · ${previewSticker.label}`
      : (conversation.lastMessagePreview ?? "Рабочая переписка"),
    time: formatMessageTime(conversation.lastMessageAt),
    unread: conversation.unreadCount,
    contour: conversation.scope === "EXTERNAL" ? "external" : "internal",
    kind: conversation.kind === "customer" ? "group" : conversation.kind,
    apiKind: conversation.kind,
    roomType: "chat",
    source: "api",
    verified: false,
    securityLevel: conversation.securityLevel,
    memberRole: conversation.memberRole,
    canPost: conversation.canPost,
    crm: conversation.crm,
    members: conversation.members,
    avatarUrl: directPeer?.avatarUrl ?? conversation.avatarUrl ?? null,
    presenceState: directPeer?.presenceState,
    statusEmoji: directPeer?.statusEmoji,
    accentColor: directPeer?.accentColor,
    profileBadge: directPeer?.profileBadge,
  };
}

function IconButton({
  label,
  children,
  onClick,
  active = false,
  className = "",
  ariaControls,
  ariaExpanded,
  disabled = false,
}: {
  label: string;
  children: React.ReactNode;
  onClick?: () => void;
  active?: boolean;
  className?: string;
  ariaControls?: string;
  ariaExpanded?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`icon-button ${active ? "is-active" : ""} ${className}`}
      aria-label={label}
      aria-controls={ariaControls}
      aria-expanded={ariaExpanded}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

function VideoNote({
  src,
  durationMs = 0,
  author,
  compact = false,
}: {
  src: string;
  durationMs?: number;
  author: string;
  compact?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [seconds, setSeconds] = useState(durationMs / 1000);

  const togglePlayback = async () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      await video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  };

  return (
    <div
      className={`video-note ${playing ? "is-playing" : ""} ${
        compact ? "is-compact" : ""
      }`}
    >
      <video
        ref={videoRef}
        src={src}
        playsInline
        preload="metadata"
        aria-label={`Видеосообщение от ${author}`}
        onClick={() => void togglePlayback()}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setProgress(0);
        }}
        onLoadedMetadata={(event) => {
          if (Number.isFinite(event.currentTarget.duration)) {
            setSeconds(event.currentTarget.duration);
          }
        }}
        onTimeUpdate={(event) => {
          const video = event.currentTarget;
          setProgress(video.duration ? video.currentTime / video.duration : 0);
          setSeconds(Math.max(0, video.duration - video.currentTime));
        }}
      />
      <svg className="video-note-progress" viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r="56" />
        <circle
          className="video-note-progress-value"
          cx="60"
          cy="60"
          r="56"
          style={{ strokeDashoffset: 351.86 * (1 - progress) }}
        />
      </svg>
      <button
        type="button"
        className="video-note-play"
        onClick={() => void togglePlayback()}
        aria-label={playing ? "Пауза" : "Воспроизвести видеосообщение"}
      >
        {playing ? <Pause size={22} /> : <Play size={23} fill="currentColor" />}
      </button>
      <span className="video-note-duration">{formatDuration(seconds)}</span>
    </div>
  );
}

function Avatar({
  initials,
  color,
  size = "medium",
  online = false,
  src = null,
  presenceState,
  statusEmoji,
  accentColor,
  badge,
}: {
  initials: string;
  color: string;
  size?: "small" | "medium" | "large";
  online?: boolean;
  src?: string | null;
  presenceState?: ApiUser["presenceState"];
  statusEmoji?: string | null;
  accentColor?: ApiUser["accentColor"];
  badge?: ApiUser["profileBadge"];
}) {
  const resolvedPresence = presenceState ?? (online ? "available" : undefined);
  return (
    <span
      className={`avatar avatar-${color} avatar-${size} ${
        accentColor ? `accent-${accentColor}` : ""
      }`}
    >
      {src ? (
        <PrivateMedia src={src} fallback={initials}>{url => <Image src={url} alt="" fill sizes="104px" unoptimized />}</PrivateMedia>
      ) : (
        initials
      )}
      {resolvedPresence && (
        <span
          className={`online-dot presence-${resolvedPresence}`}
          aria-label={
            resolvedPresence === "available"
              ? "На связи"
              : resolvedPresence === "focus"
                ? "Фокус"
                : resolvedPresence === "away"
                  ? "Отошёл"
                  : "Не беспокоить"
          }
        />
      )}
      {statusEmoji && (
        <span className="avatar-status-emoji" aria-hidden="true">
          {statusEmoji}
        </span>
      )}
      {badge && badge !== "none" && (
        <span className={`avatar-badge badge-${badge}`} aria-label={badge}>
          ✦
        </span>
      )}
    </span>
  );
}

export function DChatShell({
  currentUser,
  authMethod = "sites",
  backendAdapter,
  onRequestSignOut,
}: {
  currentUser: { name: string; email: string; role?: string };
  authMethod?: "sites" | "session";
  backendAdapter: BackendAdapter;
  onRequestSignOut?: () => void;
}) {
  const readOnly = backendAdapter.kind === "nestjs";
  const [previewAvatar, setPreviewAvatar] = useState<string | null>(null);
  const [scanState, setScanState] = useState("");
  useEffect(() => backendAdapter.watchScans?.(setScanState), [backendAdapter]);
  useEffect(() => {
    if (!scanState || scanState === "PENDING") return;
    const timeout = setTimeout(() => setScanState(""), 6000);
    return () => clearTimeout(timeout);
  }, [scanState]);
  const mediaUnavailable = readOnly && !backendAdapter.mediaRequest;
  const [selectedId, setSelectedId] = useState("");
  const [filter, setFilter] = useState<ChatFilter>("all");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [mobileView, setMobileView] = useState<"list" | "chat">("list");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [leftPanelOpen, setLeftPanelOpen] = useState(true);
  const [panelPreferencesReady, setPanelPreferencesReady] = useState(false);
  const [composerPickerOpen, setComposerPickerOpen] = useState(false);
  const [composerPickerTab, setComposerPickerTab] =
    useState<ComposerPickerTab>("stickers");
  const [stickerCategory, setStickerCategory] =
    useState<StickerCategory>("work");
  const [emojiCategory, setEmojiCategory] = useState("recent");
  const [pickerQuery, setPickerQuery] = useState("");
  const [recentStickerIds, setRecentStickerIds] = useState<string[]>([]);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [viewerProfile, setViewerProfile] = useState<ProfileModel | null>(null);
  const [online, setOnline] = useState(false);
  const [dataMode, setDataMode] = useState<"demo" | "api">("api");
  const [workspaceLoading, setWorkspaceLoading] = useState(true);
  const [workspaceLoadAttempt, setWorkspaceLoadAttempt] = useState(0);
  const [workspaceError, setWorkspaceError] =
    useState<WorkspaceLoadError | null>(null);
  const [conversationItems, setConversationItems] =
    useState<Conversation[]>([]);
  const [conversationCursor, setConversationCursor] = useState<string | null>(null);
  const [loadingMoreConversations, setLoadingMoreConversations] = useState(false);
  const [pinnedConversationIds, setPinnedConversationIds] = useState<string[]>(
    [],
  );
  const [pinnedConversationsSaving, setPinnedConversationsSaving] =
    useState(false);
  const [mutingConversationIds, setMutingConversationIds] = useState<string[]>(
    [],
  );
  const [pinnedMessagesByChat, setPinnedMessagesByChat] = useState<
    Record<string, ConversationPin | null | undefined>
  >({});
  const [pinBusyConversationIds, setPinBusyConversationIds] = useState<
    string[]
  >([]);
  const [toast, setToast] = useState<string | null>(null);
  const [messageSearchOpen, setMessageSearchOpen] = useState(false);
  const [messageQuery, setMessageQuery] = useState("");
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [contactProfileUser, setContactProfileUser] = useState<ApiUser | null>(
    null,
  );
  const [callHistoryOpen, setCallHistoryOpen] = useState(false);
  const [directoryQuery, setDirectoryQuery] = useState("");
  const [directoryUsers, setDirectoryUsers] = useState<ApiUser[]>([]);
  const [contactIds, setContactIds] = useState<string[]>([]);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [directoryError, setDirectoryError] = useState("");
  const [directoryRestricted, setDirectoryRestricted] = useState(false);
  const [directoryActionUserId, setDirectoryActionUserId] = useState<string | null>(
    null,
  );
  const [memberTargetConversationId, setMemberTargetConversationId] = useState<
    string | null
  >(null);
  const [clientChat, setClientChat] = useState(false);
  const [newChatTitle, setNewChatTitle] = useState("");
  const [creatingChat, setCreatingChat] = useState(false);
  const [newChatUserQuery, setNewChatUserQuery] = useState("");
  const [userSearchResults, setUserSearchResults] = useState<ApiUser[]>([]);
  const [selectedNewChatUsers, setSelectedNewChatUsers] = useState<ApiUser[]>([]);
  const [userSearchLoading, setUserSearchLoading] = useState(false);
  const [newChatSearchError, setNewChatSearchError] = useState<string | null>(
    null,
  );
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteEmails, setInviteEmails] = useState<string[]>([]);
  const [createdInvitations, setCreatedInvitations] = useState<
    CreatedInvitation[]
  >([]);
  const [reactionPickerFor, setReactionPickerFor] = useState<string | null>(
    null,
  );
  const [messageMenu, setMessageMenu] = useState<MessageMenuState | null>(null);
  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  const [forwardingMessage, setForwardingMessage] = useState<Message | null>(
    null,
  );
  const [reportingMessage, setReportingMessage] = useState<Message | null>(null);
  const [reportReason, setReportReason] = useState<ReportReason>("spam");
  const [reportDetails, setReportDetails] = useState("");
  const [messageActionPending, setMessageActionPending] = useState(false);
  const [featureFlags, setFeatureFlags] = useState<Record<string, boolean>>({
    calls: true,
    voice_messages: true,
    video_messages: true,
    message_forwarding: true,
    external_guests: true,
  });
  const [callMode, setCallMode] = useState<"audio" | "video" | null>(null);
  const [callMuted, setCallMuted] = useState(false);
  const [callCameraOff, setCallCameraOff] = useState(false);
  const [callStatus, setCallStatus] = useState<
    "requesting" | "ready" | "error"
  >("requesting");
  const [callError, setCallError] = useState("");
  const [callSeconds, setCallSeconds] = useState(0);
  const [callSession, setCallSession] = useState<ApiCall | null>(null);
  const [callParticipants, setCallParticipants] = useState<
    ApiCallParticipant[]
  >([]);
  const [callConnected, setCallConnected] = useState(false);
  const [callRelayAvailable, setCallRelayAvailable] = useState(false);
  const [callScreenSharing, setCallScreenSharing] = useState(false);
  const [callFullscreen, setCallFullscreen] = useState(false);
  const [callQuality, setCallQuality] = useState<{
    label: "excellent" | "good" | "unstable" | "connecting";
    latencyMs: number | null;
    packetLoss: number | null;
  }>({ label: "connecting", latencyMs: null, packetLoss: null });
  const [mediaDevices, setMediaDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState("");
  const [selectedCameraId, setSelectedCameraId] = useState("");
  const [selectedSpeakerId, setSelectedSpeakerId] = useState("");
  const [callDevicePanelOpen, setCallDevicePanelOpen] = useState(false);
  const [incomingCall, setIncomingCall] = useState<ApiCallBundle | null>(null);
  const [archivedIds, setArchivedIds] = useState<string[]>([]);
  const [recordingKind, setRecordingKind] = useState<
    "voice" | "video" | null
  >(null);
  const [recordingRequestKind, setRecordingRequestKind] = useState<
    "voice" | "video" | null
  >(null);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [pendingMedia, setPendingMedia] = useState<PendingMedia | null>(null);
  const [pendingAttachment, setPendingAttachment] =
    useState<PendingAttachment | null>(null);
  const [attachmentProcessing, setAttachmentProcessing] = useState(false);
  const [mediaPreview, setMediaPreview] = useState<{
    url: string;
    name: string;
  } | null>(null);
  const [attachmentUploading, setAttachmentUploading] = useState(false);
  const [mediaUploading, setMediaUploading] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [resourcePanel, setResourcePanel] = useState<"files" | "links" | null>(
    null,
  );
  const [resourceLoading, setResourceLoading] = useState(false);
  const [resourceError, setResourceError] = useState("");
  const [conversationMedia, setConversationMedia] = useState<
    ConversationMediaResource[]
  >([]);
  const [conversationLinks, setConversationLinks] = useState<
    ConversationLinkResource[]
  >([]);
  const [apiViewerId, setApiViewerId] = useState<string | null>(null);
  const [customer, setCustomer] = useState(readOnly && String(currentUser.role) === "customer");
  const [viewerIsAdmin, setViewerIsAdmin] = useState(() =>
    ["owner", "admin"].includes(currentUser.role ?? ""),
  );
  const [loadedMessageChatIds, setLoadedMessageChatIds] = useState<string[]>([]);
  const [messageCursorsByChat, setMessageCursorsByChat] = useState<
    Record<string, string | null | undefined>
  >({});
  const [loadingMessageChatIds, setLoadingMessageChatIds] = useState<string[]>(
    [],
  );
  const [messagesByChat, setMessagesByChat] = useState<Record<string, Message[]>>(
    {},
  );
  const searchRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const newChatDialogRef = useRef<HTMLElement>(null);
  const directoryDialogRef = useRef<HTMLElement>(null);
  const resourceDialogRef = useRef<HTMLElement>(null);
  const inviteResultDialogRef = useRef<HTMLElement>(null);
  const callDialogRef = useRef<HTMLElement>(null);
  const messageActionDialogRef = useRef<HTMLElement>(null);
  const callVideoRef = useRef<HTMLVideoElement>(null);
  const callRemoteVideoRef = useRef<HTMLVideoElement>(null);
  const callRemoteAudioRef = useRef<HTMLAudioElement>(null);
  const callCardRef = useRef<HTMLElement>(null);
  const recorderVideoRef = useRef<HTMLVideoElement>(null);
  const composerPickerRef = useRef<HTMLFormElement>(null);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const messageMenuRef = useRef<HTMLDivElement>(null);
  const messageMenuTriggerRef = useRef<HTMLElement | null>(null);
  const pendingReactionKeysRef = useRef(new Set<string>());
  const [phase,setPhase]=useState<Phase>("connecting");
  const stream=useRef<ReturnType<typeof startRealtime>|null>(null);
  const anchors=useRef(new Map<string,string|null>());
  const readsRef = useRef(new ReadProgress());
  const snapshotRef = useRef({items: conversationItems, selected: selectedId, messages: messagesByChat});
  useEffect(() => {
    snapshotRef.current = {items: conversationItems, selected: selectedId, messages: messagesByChat};
  }, [conversationItems, selectedId, messagesByChat]);
  const selectedConversationIdRef = useRef(selectedId);
  const pendingReadReceiptsRef = useRef(new Map<string, string>());
  const confirmedReadReceiptsRef = useRef(new Map<string, string>());
  const failedReadReceiptsRef = useRef(
    new Map<string, { messageId: string; retryAfter: number }>(),
  );
  const longPressTimerRef = useRef<number | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaChunksRef = useRef<Blob[]>([]);
  const discardRecordingRef = useRef(false);
  const recordingStartedAtRef = useRef(0);
  const recordingConversationIdRef = useRef<string | null>(null);
  const mediaCaptureRequestRef = useRef(0);
  const localMessageBlobUrlsRef = useRef(new Set<string>());
  const callStreamRef = useRef<MediaStream | null>(null);
  const callPeerRef = useRef<RTCPeerConnection | null>(null);
  const callRemoteStreamRef = useRef<MediaStream | null>(null);
  const callSessionRef = useRef<ApiCall | null>(null);
  const callParticipantsRef = useRef<ApiCallParticipant[]>([]);
  const callIceConfigRef = useRef<RTCConfiguration>({
    iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }],
  });
  const callCursorRef = useRef("");
  const callOfferSentRef = useRef(false);
  const callIceRestartedRef = useRef(false);
  const callEndingRef = useRef(false);
  const reconciledCallIdsRef = useRef(new Set<string>());
  const reportedStaleCallIdsRef = useRef(new Set<string>());
  const callPendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const callAttemptRef = useRef(0);
  const callScreenTrackRef = useRef<MediaStreamTrack | null>(null);
  const endCallRef = useRef<() => void>(() => undefined);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const input = composerInputRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 144)}px`;
  }, [draft, selectedId, mobileView]);

  useEffect(() => {
    selectedConversationIdRef.current = selectedId;
  }, [selectedId]);

  const selected =
    conversationItems.find(
      (conversation) => conversation.id === selectedId,
    ) ?? emptyWorkspaceConversation;
  const hasSelectedConversation = selected.id !== emptyWorkspaceConversation.id;
  const selectedActiveMembers =
    selected.members?.filter((member) => member.status !== "disabled") ?? [];
  const selectedViewerMembership = selected.members?.find(
    (member) => member.id === apiViewerId,
  );
  const selectedClient = readOnly && selected.apiKind === "customer" && selected.contour === "external";
  const canManageSelectedConversation = !customer &&
    (!readOnly || (Boolean(backendAdapter.addMember && backendAdapter.removeMember) &&
      (selected.apiKind === "group" || selected.apiKind === "channel" || selectedClient))) &&
    (viewerIsAdmin ||
      selectedViewerMembership?.conversationRole === "owner" ||
      selectedViewerMembership?.conversationRole === "admin");
  const externalInvite = readOnly && (memberTargetConversationId ? selectedClient : clientChat);
  const canInvite = externalInvite
    ? featureFlags.external_guests && (memberTargetConversationId ? canManageSelectedConversation : !customer)
    : !readOnly || viewerIsAdmin;
  const canDeleteSelectedConversation = !customer &&
    (!readOnly || (Boolean(backendAdapter.deleteChat))) &&
    (viewerIsAdmin || selectedViewerMembership?.conversationRole === "owner");
  const regularMemberCanManageSelectedPin =
    (selected.apiKind === "direct" || selected.apiKind === "group") &&
    selected.memberRole === "member" &&
    selected.canPost === true;
  const canManageSelectedPin =
    (!readOnly || Boolean(backendAdapter.setTopic)) &&
    currentUser.role !== "auditor" &&
    (viewerIsAdmin ||
      selected.memberRole === "owner" ||
      selected.memberRole === "admin" ||
      regularMemberCanManageSelectedPin);
  const selectedPinnedMessage = pinnedMessagesByChat[selected.id] ?? null;
  const selectedConversationIsPinned = pinnedConversationIds.includes(
    selected.id,
  );
  const selectedConversationPinDisabled =
    (readOnly && !backendAdapter.replacePinnedConversations) ||
    pinnedConversationsSaving ||
    selected.source !== "api" ||
    (!selectedConversationIsPinned && pinnedConversationIds.length >= 8);
  const canStartCall =
    !readOnly &&
    featureFlags.calls !== false &&
    dataMode === "api" &&
    selected.source === "api" &&
    selected.kind !== "channel" &&
    selectedActiveMembers.length === 2;
  const callUnavailableLabel =
    featureFlags.calls === false
      ? "Звонки отключены администратором"
      : selected.kind === "channel"
        ? "Звонки недоступны в каналах"
        : dataMode !== "api" || selected.source !== "api"
          ? "Звонок станет доступен после входа в аккаунт"
          : selectedActiveMembers.length !== 2
            ? "Для звонка нужен ровно один активный собеседник"
            : "";
  const messages = selected.id === emptyWorkspaceConversation.id ? [] : messagesByChat[selected.id] ?? [
    {
      id: `empty-${selected.id}`,
      author: "DChat",
      initials: "D",
      color: "system",
      text: "Это начало переписки. История доступна участникам разговора.",
      time: "сейчас",
      system: true,
    },
  ];
  const [recordingAccess, setRecordingAccess] = useState<{id: string; voice: boolean; video: boolean} | null>(null);
  useEffect(() => {
    if (!backendAdapter.mediaRequest || selected.source !== "api" || !hasSelectedConversation) return;
    const controller = new AbortController();
    const id = selected.id;
    void backendAdapter.mediaRequest("/conversations/" + id + "/media/access", {signal: controller.signal})
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json() as { voice?: boolean; video?: boolean };
        if (!controller.signal.aborted) setRecordingAccess({id, voice: data.voice === true, video: data.video === true});
      }).catch(() => { if (!controller.signal.aborted) setRecordingAccess(null); });
    return () => controller.abort();
  }, [backendAdapter, selected.id, selected.source, hasSelectedConversation]);
  const voiceDisabled = readOnly ? !featureFlags.voice_messages || recordingAccess?.id !== selected.id || !recordingAccess.voice : featureFlags.voice_messages === false;
  const videoDisabled = readOnly ? !featureFlags.video_messages || recordingAccess?.id !== selected.id || !recordingAccess.video : featureFlags.video_messages === false;
  const callRemoteParticipant = callParticipants.find(
    (participant) => participant.userId !== apiViewerId,
  );
  const incomingConversation = incomingCall
    ? conversationItems.find(
        (conversation) => conversation.id === incomingCall.call.conversationId,
      )
    : null;
  const canCopyFromSelectedConversation =
    (selected.securityLevel ?? "standard") === "standard" ||
    (selected.securityLevel === "confidential" && viewerIsAdmin);
  const canForwardFromSelectedConversation =
    (selected.securityLevel ?? "standard") === "standard";
  const unreadTotal = conversationItems.reduce(
    (total, conversation) => total + conversation.unread,
    0,
  );
  const normalizedMessageQuery = messageQuery
    .trim()
    .toLocaleLowerCase("ru");
  const visibleMessages = normalizedMessageQuery
    ? messages.filter((message) =>
        `${message.author} ${message.text}`
          .toLocaleLowerCase("ru")
          .includes(normalizedMessageQuery),
      )
    : messages;
  const { viewportRef: messageViewportRef, contentRef: messageContentRef, onScroll: onMessageScroll } = useMessageScroll(selected.id, visibleMessages, normalizedMessageQuery, !callHistoryOpen);
  const loadedMediaCount = messages.filter(
    (message) => message.attachment || message.media,
  ).length;
  const loadedLinkCount = new Set(
    messages.flatMap((message) =>
      Array.from(message.text.matchAll(/https?:\/\/[^\s<>"']+/giu), (match) =>
        match[0].replace(/[),.;!?\]}]+$/u, ""),
      ),
    ),
  ).size;
  const normalizedPickerQuery = pickerQuery.trim().toLocaleLowerCase("ru");
  const recentStickers = recentStickerIds
    .map((id) => dchatStickers.find((sticker) => sticker.id === id))
    .filter((sticker): sticker is DChatSticker => Boolean(sticker));
  const visibleStickers = (
    normalizedPickerQuery
      ? dchatStickers
      : stickerCategory === "recent"
        ? recentStickers
        : dchatStickers.filter((sticker) => sticker.category === stickerCategory)
  ).filter(
    (sticker) =>
      !normalizedPickerQuery ||
      `${sticker.label} ${sticker.emoji}`
        .toLocaleLowerCase("ru")
        .includes(normalizedPickerQuery),
  );
  const activeEmojiGroup =
    emojiGroups.find((group) => group.id === emojiCategory) ?? emojiGroups[0]!;
  const visibleEmoji = (
    normalizedPickerQuery
      ? Array.from(new Set(emojiGroups.flatMap((group) => group.emojis)))
      : activeEmojiGroup.emojis
  ).filter(
    (emoji) => !normalizedPickerQuery || emoji.includes(normalizedPickerQuery),
  );
  const selectedMembers = selected.members ?? [];

  const visibleConversations = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase("ru");
    return conversationItems.filter((conversation) => {
      if (archivedIds.includes(conversation.id)) return false;
      const matchesFilter =
        filter === "all" ||
        (filter === "unread" && conversation.unread > 0) ||
        (filter === "groups" && conversation.kind === "group");
      const matchesQuery =
        !normalizedQuery ||
        `${conversation.title} ${conversation.preview}`
          .toLocaleLowerCase("ru")
          .includes(normalizedQuery);
      return matchesFilter && matchesQuery;
    });
  }, [archivedIds, conversationItems, filter, query]);

  const pinEligibleConversations = useMemo<PinnedChatSummary[]>(
    () =>
      conversationItems.filter(
        (conversation) => !archivedIds.includes(conversation.id),
      ),
    [archivedIds, conversationItems],
  );

  const authMethodLabel =
    authMethod === "sites" ? "Sites / ChatGPT" : "Учётная запись DChat";
  const [profileName, setProfileName] = useState<string>();
  const displayUserName = viewerProfile?.displayName ?? profileName ?? currentUser.name;
  const displayUserEmail = viewerProfile?.email ?? currentUser.email;
  const handleProfileSaved = useCallback((profile: ProfileModel) => {
    setViewerProfile(profile);
  }, []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  useEffect(() => {
    let storedLeftPanel: string | null = null;
    let storedRightPanel: string | null = null;
    let storedRecentStickerIds: string[] = [];
    try {
      storedLeftPanel = window.localStorage.getItem(
        LEFT_PANEL_PREFERENCE,
      );
      storedRightPanel = window.localStorage.getItem(
        RIGHT_PANEL_PREFERENCE,
      );
      const storedRecentStickers = window.localStorage.getItem(
        RECENT_STICKERS_PREFERENCE,
      );
      if (storedRecentStickers) {
        const parsed = JSON.parse(storedRecentStickers) as unknown;
        if (Array.isArray(parsed)) {
          storedRecentStickerIds = parsed
            .filter((value): value is string => typeof value === "string")
            .slice(0, 12);
        }
      }
    } catch {
      // Storage can be unavailable in hardened/private browser contexts.
    }
    const preferenceTimer = window.setTimeout(() => {
      setLeftPanelOpen(
        storedLeftPanel === null ? true : storedLeftPanel === "1",
      );
      setDetailsOpen(
        window.matchMedia("(min-width: 1440px)").matches &&
          (storedRightPanel === null || storedRightPanel === "1"),
      );
      setRecentStickerIds(storedRecentStickerIds);
      setPanelPreferencesReady(true);
    }, 0);
    return () => window.clearTimeout(preferenceTimer);
  }, []);

  useEffect(() => {
    if (!panelPreferencesReady) return;
    try {
      window.localStorage.setItem(
        LEFT_PANEL_PREFERENCE,
        leftPanelOpen ? "1" : "0",
      );
      window.localStorage.setItem(
        RIGHT_PANEL_PREFERENCE,
        detailsOpen ? "1" : "0",
      );
      window.localStorage.setItem(
        RECENT_STICKERS_PREFERENCE,
        JSON.stringify(recentStickerIds.slice(0, 12)),
      );
    } catch {
      // Preferences are a progressive enhancement; the chat remains usable.
    }
  }, [
    detailsOpen,
    leftPanelOpen,
    panelPreferencesReady,
    recentStickerIds,
  ]);

  useEffect(() => {
    if (!composerPickerOpen) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !composerPickerRef.current?.contains(event.target)
      ) {
        setComposerPickerOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () =>
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [composerPickerOpen]);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const closeProfileOnOutsidePointer = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !profileMenuRef.current?.contains(event.target)
      ) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeProfileOnOutsidePointer);
    return () =>
      document.removeEventListener(
        "pointerdown",
        closeProfileOnOutsidePointer,
      );
  }, [profileMenuOpen]);

  useEffect(() => {
    if (!messageMenu) return;
    const focusTimer = window.setTimeout(
      () => messageMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus(),
      0,
    );
    const closeMessageMenu = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !messageMenuRef.current?.contains(event.target)
      ) {
        setMessageMenu(null);
      }
    };
    const closeOnViewportChange = () => setMessageMenu(null);
    document.addEventListener("pointerdown", closeMessageMenu);
    window.addEventListener("resize", closeOnViewportChange);
    window.addEventListener("scroll", closeOnViewportChange, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("pointerdown", closeMessageMenu);
      window.removeEventListener("resize", closeOnViewportChange);
      window.removeEventListener("scroll", closeOnViewportChange, true);
      window.setTimeout(() => messageMenuTriggerRef.current?.focus(), 0);
    };
  }, [messageMenu]);

  useEffect(() => {
    if (!directoryOpen) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setDirectoryLoading(true);
      setDirectoryError("");
      setDirectoryRestricted(false);
      try {
        if (dataMode === "demo") {
          const needle = directoryQuery.trim().toLocaleLowerCase("ru");
          const demoDirectory: ApiUser[] = [
            {
              id: "demo-maria",
              displayName: "Мария Волкова",
              email: "m.volkova@north.example",
              jobTitle: "Руководитель проекта",
              bio: "Помогаю командам превращать сложные задачи в понятный план.",
              role: "member",
              accountType: "internal",
              presenceState: "available",
            },
            {
              id: "demo-ilya",
              displayName: "Илья Соколов",
              email: "i.sokolov@d-group.ru",
              jobTitle: "Product Lead",
              bio: "Люблю простые продукты, честные метрики и сильные команды.",
              role: "member",
              accountType: "internal",
              presenceState: "focus",
            },
            {
              id: "demo-anna",
              displayName: "Анна Крылова",
              email: "a.krylova@d-group.ru",
              jobTitle: "Аккаунт-менеджер",
              bio: "Всегда рада обсудить идею или помочь найти нужного человека.",
              role: "manager",
              accountType: "internal",
              presenceState: "available",
            },
          ];
          setDirectoryUsers(
            demoDirectory.filter((user) =>
              `${user.displayName} ${user.email ?? ""} ${user.jobTitle ?? ""} ${user.bio ?? ""}`
                .toLocaleLowerCase("ru")
                .includes(needle),
            ),
          );
          return;
        }
        const contactsResponse = backendAdapter.getContacts
          ? await backendAdapter.getContacts(controller.signal)
          : await fetch("/api/contacts?limit=100", {
              credentials: "same-origin",
              cache: "no-store",
              headers: { accept: "application/json" },
              signal: controller.signal,
            });
        const contactsPayload = (await contactsResponse.json().catch(() => ({}))) as {
          contacts?: ApiUser[];
          error?: { message?: string };
        };
        if (!contactsResponse.ok) {
          throw new Error(contactsPayload.error?.message || "Контакты недоступны");
        }
        const savedContacts = (contactsPayload.contacts ?? []).filter(
          (user) => user.id && user.displayName && user.id !== apiViewerId,
        );
        const savedIds = savedContacts.map((user) => user.id);
        setContactIds(savedIds);
        if (!directoryQuery.trim()) {
          setDirectoryUsers(savedContacts.map((user) => ({ ...user, isContact: true })));
          return;
        }

        const response = backendAdapter.searchUsers
          ? await backendAdapter.searchUsers(directoryQuery.trim(), 50, controller.signal)
          : await fetch(
              `/api/users/search?q=${encodeURIComponent(directoryQuery.trim())}&limit=50`,
              {
                credentials: "same-origin",
                cache: "no-store",
                headers: { accept: "application/json" },
                signal: controller.signal,
              },
            );
        const payload = (await response.json().catch(() => ({}))) as {
          users?: ApiUser[];
          error?: { message?: string };
        };
        if (!response.ok) throw new Error(payload.error?.message || "Поиск недоступен");
        const savedSet = new Set(savedIds);
        setDirectoryUsers(
          (payload.users ?? [])
            .filter((user) => user.id && user.displayName && user.id !== apiViewerId)
            .map((user) => ({ ...user, isContact: savedSet.has(user.id) })),
        );
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setDirectoryError(
            error instanceof Error ? error.message : "Не удалось загрузить контакты",
          );
        }
      } finally {
        if (!controller.signal.aborted) setDirectoryLoading(false);
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [apiViewerId, backendAdapter, dataMode, directoryOpen, directoryQuery]);

  useEffect(() => {
    if (!newChatOpen) return;
    const normalizedQuery = newChatUserQuery.trim();
    if (normalizedQuery.length < 2) return;
    const unavailableUserIds = new Set([
      ...selectedNewChatUsers.map((user) => user.id),
      ...(memberTargetConversationId === selected.id
        ? (selected.members ?? []).map((member) => member.id)
        : []),
    ]);

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setUserSearchLoading(true);
      setNewChatSearchError(null);
      try {
        if (dataMode === "demo") {
          const demoDirectory: ApiUser[] = [
            {
              id: "demo-maria",
              displayName: "Мария Волкова",
              email: "m.volkova@north.example",
              role: "member",
              accountType: "internal",
            },
            {
              id: "demo-ilya",
              displayName: "Илья Соколов",
              email: "i.sokolov@d-group.ru",
              role: "member",
              accountType: "internal",
            },
            {
              id: "demo-anna",
              displayName: "Анна Крылова",
              email: "a.krylova@d-group.ru",
              role: "manager",
              accountType: "internal",
            },
          ];
          const needle = normalizedQuery.toLocaleLowerCase("ru");
          setUserSearchResults(
            demoDirectory.filter(
              (user) =>
                !unavailableUserIds.has(user.id) &&
                `${user.displayName} ${user.email ?? ""}`
                  .toLocaleLowerCase("ru")
                  .includes(needle),
            ),
          );
          return;
        }

        const response = backendAdapter.searchUsers
          ? await backendAdapter.searchUsers(normalizedQuery, 20, controller.signal)
          : await fetch(
              `/api/users/search?q=${encodeURIComponent(normalizedQuery)}&limit=20`,
              {
                credentials: "same-origin",
                headers: { accept: "application/json" },
                signal: controller.signal,
              },
            );
        if (!response.ok) {
          throw new Error(`Directory API returned ${response.status}`);
        }
        const payload = (await response.json()) as { users?: ApiUser[] };
        setUserSearchResults(
          (payload.users ?? []).filter(
            (user) =>
              user.id &&
              user.displayName &&
              user.id !== apiViewerId &&
              !unavailableUserIds.has(user.id),
          ),
        );
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setNewChatSearchError(
            backendAdapter.kind === "nestjs" ? "Каталог недоступен." : "Каталог недоступен. Можно добавить участника по email.",
          );
        }
      } finally {
        if (!controller.signal.aborted) setUserSearchLoading(false);
      }
    }, 260);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    apiViewerId,
    backendAdapter,
    dataMode,
    memberTargetConversationId,
    newChatOpen,
    newChatUserQuery,
    selected.id,
    selected.members,
    selectedNewChatUsers,
  ]);

  useEffect(() => {
    if (!recordingKind) return;
    const updateTimer = () => {
      const seconds = Math.max(
        0,
        (Date.now() - recordingStartedAtRef.current) / 1000,
      );
      setRecordingSeconds(seconds);
      const limit = recordingKind === "video" ? 60 : 180;
      if (
        seconds >= limit &&
        mediaRecorderRef.current?.state === "recording"
      ) {
        mediaRecorderRef.current.stop();
      }
    };
    updateTimer();
    const timer = window.setInterval(updateTimer, 250);
    return () => window.clearInterval(timer);
  }, [recordingKind]);

  useEffect(() => {
    if (recordingKind !== "video") return;
    const video = recorderVideoRef.current;
    const stream = mediaStreamRef.current;
    if (!video || !stream) return;
    video.srcObject = stream;
    video.muted = true;
    void video.play().catch(() => undefined);
    return () => {
      if (video.srcObject === stream) video.srcObject = null;
    };
  }, [recordingKind]);

  const pendingMediaPreviewUrl = pendingMedia?.url;
  useEffect(() => {
    if (!pendingMediaPreviewUrl) return;
    return () => URL.revokeObjectURL(pendingMediaPreviewUrl);
  }, [pendingMediaPreviewUrl]);

  const refreshMediaDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const devices = await navigator.mediaDevices.enumerateDevices();
    setMediaDevices(devices);
  }, []);

  useEffect(() => {
    if (!navigator.mediaDevices) return;
    const onDeviceChange = () => void refreshMediaDevices();
    navigator.mediaDevices.addEventListener?.("devicechange", onDeviceChange);
    return () =>
      navigator.mediaDevices.removeEventListener?.(
        "devicechange",
        onDeviceChange,
      );
  }, [refreshMediaDevices]);

  const prepareCallMedia = useCallback(
    async (mode: "audio" | "video"): Promise<MediaStream> => {
      if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
        throw new Error(
          "Откройте DChat по HTTPS или через localhost в современном браузере.",
        );
      }

      const mediaConstraints = (useSelectedDevices: boolean): MediaStreamConstraints => ({
        audio: {
          echoCancellation: true,
          noiseSuppression:
            viewerProfile?.settings.callNoiseSuppression ?? true,
          autoGainControl: viewerProfile?.settings.callAutoGain ?? true,
          ...(useSelectedDevices && selectedMicId
            ? { deviceId: { exact: selectedMicId } }
            : {}),
        },
        video:
          mode === "video"
            ? {
                ...(useSelectedDevices && selectedCameraId
                  ? { deviceId: { exact: selectedCameraId } }
                  : { facingMode: "user" }),
                width: {
                  ideal:
                    viewerProfile?.settings.callHdVideo === false ? 960 : 1280,
                },
                height: {
                  ideal:
                    viewerProfile?.settings.callHdVideo === false ? 540 : 720,
                },
                frameRate: { ideal: 30, max: 30 },
              }
            : false,
      });

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia(
          mediaConstraints(true),
        );
      } catch (error) {
        const name =
          error && typeof error === "object" && "name" in error
            ? String(error.name)
            : "";
        if (
          (selectedMicId || selectedCameraId) &&
          (name === "OverconstrainedError" || name === "NotFoundError")
        ) {
          stream = await navigator.mediaDevices.getUserMedia(
            mediaConstraints(false),
          );
        } else {
          throw error;
        }
      }

      callStreamRef.current?.getTracks().forEach((track) => track.stop());
      callStreamRef.current = stream;
      setCallMuted(false);
      setCallCameraOff(mode !== "video");
      const micId = stream.getAudioTracks()[0]?.getSettings().deviceId;
      const cameraId = stream.getVideoTracks()[0]?.getSettings().deviceId;
      if (micId) setSelectedMicId(micId);
      if (cameraId) setSelectedCameraId(cameraId);
      void refreshMediaDevices();
      return stream;
    },
    [
      refreshMediaDevices,
      selectedCameraId,
      selectedMicId,
      viewerProfile?.settings.callAutoGain,
      viewerProfile?.settings.callHdVideo,
      viewerProfile?.settings.callNoiseSuppression,
    ],
  );

  const describeCallMediaError = (
    error: unknown,
    mode: "audio" | "video",
  ): string => {
    if (error instanceof Error && error.message.startsWith("Откройте DChat")) {
      return error.message;
    }
    const name =
      error && typeof error === "object" && "name" in error
        ? String(error.name)
        : "";
    const devices = mode === "video" ? "микрофону и камере" : "микрофону";
    return name === "NotAllowedError"
      ? `Разрешите DChat доступ к ${devices} в настройках браузера.`
      : name === "NotFoundError"
        ? mode === "video"
          ? "Подходящие микрофон или камера не найдены."
          : "Подходящий микрофон не найден."
        : name === "NotReadableError"
          ? "Устройство занято другим приложением. Закройте его и повторите."
          : mode === "video"
            ? "Не удалось открыть микрофон или камеру."
            : "Не удалось открыть микрофон.";
  };

  useEffect(() => {
    if (!callMode || callStatus !== "ready" || !callStreamRef.current) return;
    const videoElement = callVideoRef.current;
    if (videoElement) {
      videoElement.srcObject = callStreamRef.current;
      void videoElement.play().catch(() => undefined);
    }
  }, [callMode, callStatus]);

  useEffect(() => {
    const remoteStream = callRemoteStreamRef.current;
    if (!callMode || !remoteStream) return;
    const output =
      callMode === "video"
        ? callRemoteVideoRef.current
        : callRemoteAudioRef.current;
    if (!output) return;
    output.srcObject = remoteStream;
    void output.play().catch(() => undefined);
  }, [callConnected, callMode, callStatus]);

  useEffect(() => {
    if (!callMode || !callConnected) return;
    const timer = window.setInterval(
      () => setCallSeconds((seconds) => seconds + 1),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [callConnected, callMode]);

  useEffect(() => {
    if (!callMode || !callConnected) return;
    let cancelled = false;
    const measure = async () => {
      const peer = callPeerRef.current;
      if (!peer) return;
      const reports = await peer.getStats();
      let latencyMs: number | null = null;
      let packetsLost = 0;
      let packetsReceived = 0;
      reports.forEach((report) => {
        const stat = report as RTCStats & {
          type: string;
          state?: string;
          nominated?: boolean;
          currentRoundTripTime?: number;
          packetsLost?: number;
          packetsReceived?: number;
        };
        if (
          stat.type === "candidate-pair" &&
          stat.state === "succeeded" &&
          stat.nominated &&
          typeof stat.currentRoundTripTime === "number"
        ) {
          latencyMs = Math.round(stat.currentRoundTripTime * 1_000);
        }
        if (stat.type === "inbound-rtp") {
          packetsLost += Math.max(0, stat.packetsLost ?? 0);
          packetsReceived += Math.max(0, stat.packetsReceived ?? 0);
        }
      });
      const packetLoss =
        packetsLost + packetsReceived > 0
          ? Number(
              ((packetsLost / (packetsLost + packetsReceived)) * 100).toFixed(1),
            )
          : null;
      const label =
        (latencyMs ?? 0) > 350 || (packetLoss ?? 0) > 5
          ? "unstable"
          : (latencyMs ?? 0) > 180 || (packetLoss ?? 0) > 2
            ? "good"
            : "excellent";
      if (!cancelled) setCallQuality({ label, latencyMs, packetLoss });
    };
    void measure().catch(() => undefined);
    const timer = window.setInterval(
      () => void measure().catch(() => undefined),
      2_500,
    );
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [callConnected, callMode]);

  useEffect(() => {
    const handleFullscreenChange = () =>
      setCallFullscreen(document.fullscreenElement === callCardRef.current);
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () =>
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  useEffect(() => {
    if (!callMode || !selectedSpeakerId) return;
    const output =
      callMode === "video"
        ? callRemoteVideoRef.current
        : callRemoteAudioRef.current;
    const sinkCapable = output as
      | (HTMLMediaElement & {
          setSinkId?: (deviceId: string) => Promise<void>;
        })
      | null;
    void sinkCapable
      ?.setSinkId?.(selectedSpeakerId)
      .catch(() => setCallError("Браузер не разрешил сменить устройство вывода."));
  }, [callMode, selectedSpeakerId]);

  useEffect(
    () => () => {
      mediaCaptureRequestRef.current += 1;
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
      }
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        mediaRecorderRef.current.stop();
      }
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
      callPeerRef.current?.close();
      callRemoteStreamRef.current
        ?.getTracks()
        .forEach((track) => track.stop());
      callStreamRef.current?.getTracks().forEach((track) => track.stop());
      localMessageBlobUrlsRef.current.forEach((url) =>
        URL.revokeObjectURL(url),
      );
      localMessageBlobUrlsRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "b"
      ) {
        event.preventDefault();
        setLeftPanelOpen((value) => !value);
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "i"
      ) {
        event.preventDefault();
        setDetailsOpen((value) => !value);
      }
      if (event.altKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        setComposerPickerOpen((value) => !value);
      }
      if (event.key === "Escape") {
        setNewChatOpen(false);
        setDirectoryOpen(false);
        setContactProfileUser(null);
        setResourcePanel(null);
        setMemberTargetConversationId(null);
        setCreatedInvitations([]);
        endCallRef.current();
        setForwardingMessage(null);
        setReportingMessage(null);
        setMessageMenu(null);
        setReplyingTo(null);
        setDetailsOpen(false);
        setMessageSearchOpen(false);
        setReactionPickerFor(null);
        setComposerPickerOpen(false);
        setProfileMenuOpen(false);
        setSettingsOpen(false);
      }
    };
    const initialStateTimer = window.setTimeout(
      () => setOnline(navigator.onLine),
      0,
    );
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("keydown", handleShortcut);
    return () => {
      window.clearTimeout(initialStateTimer);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("keydown", handleShortcut);
    };
  }, []);

  useEffect(() => {
    if (
      !newChatOpen &&
      !directoryOpen &&
      !resourcePanel &&
      createdInvitations.length === 0 &&
      !callMode &&
      !forwardingMessage &&
      !reportingMessage
    )
      return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const dialog = directoryOpen
      ? directoryDialogRef.current
      : resourcePanel
        ? resourceDialogRef.current
        : newChatOpen
      ? newChatDialogRef.current
      : createdInvitations.length > 0
        ? inviteResultDialogRef.current
      : callMode
        ? callDialogRef.current
        : messageActionDialogRef.current;
    const focusableSelector =
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusTimer = window.setTimeout(() => {
      (dialog?.querySelector<HTMLElement>(focusableSelector) ?? dialog)?.focus();
    }, 0);
    const trapFocus = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Tab" || !dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(focusableSelector),
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable.at(-1)!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", trapFocus);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", trapFocus);
      previouslyFocused?.focus();
    };
  }, [
    callMode,
    createdInvitations.length,
    directoryOpen,
    forwardingMessage,
    newChatOpen,
    reportingMessage,
    resourcePanel,
  ]);

  useEffect(() => {
    const controller = new AbortController();

    const resetReads = () => {
      readsRef.current = new ReadProgress();
      pendingReadReceiptsRef.current.clear();
      confirmedReadReceiptsRef.current.clear();
      failedReadReceiptsRef.current.clear();
    };
    const unregister = backendAdapter.onRealtimeStop?.(resetReads);
    const loadWorkspace = async () => {
      setWorkspaceLoading(true);
      setWorkspaceError(null);
      resetReads();
      setPinnedMessagesByChat({});
      try {
        const currentUrl = new URL(window.location.href);
        const notificationConversationId =
          currentUrl.searchParams.get("source") === "notification"
            ? currentUrl.searchParams.get("conversation")
            : null;
        const response = await backendAdapter.getWorkspace(
          controller.signal,
          notificationConversationId ?? undefined,
        );
        const payload = (await response.json().catch(() => ({}))) as
          | ApiWorkspace
          | { error?: { code?: string; message?: string } };

        if (!response.ok) {
          const kind: WorkspaceLoadError["kind"] =
            response.status === 401
              ? "signed-out"
              : response.status === 403
                ? "access"
                : "unavailable";
          setConversationItems([]);
          setMessagesByChat({});
          setApiViewerId(null);
          setSelectedId("");
          setMobileView("list");
          setDetailsOpen(false);
          setWorkspaceError(
            kind === "signed-out"
              ? {
                  kind,
                  title: "Сессия завершена",
                  message: "Войдите снова, чтобы загрузить чаты.",
                }
              : kind === "access"
                ? {
                    kind,
                    title: "Нет доступа к пространству",
                    message:
                      "Аккаунт распознан, но доступ к чатам ещё не открыт.",
                  }
                : {
                    kind,
                    title: "Не удалось загрузить чаты",
                    message:
                      "Проверьте соединение и повторите загрузку DChat.",
                  },
          );
          return;
        }

        const workspace = payload as ApiWorkspace;
        if (
          !workspace.viewer?.id ||
          !Array.isArray(workspace.conversations)
        ) {
          throw new Error("Bootstrap returned an invalid workspace");
        }

        const apiConversations = workspace.conversations.map((conversation) =>
          mapApiConversation(conversation, workspace.viewer.id),
        );
        const apiMessages = Object.fromEntries(
          Object.entries(workspace.messagesByConversation ?? {}).map(
            ([conversationId, items]) => [
              conversationId,
              items.map((message) =>
                mapApiMessage(message, workspace.viewer.id),
              ),
            ],
          ),
        );

        anchors.current=new Map(apiConversations.map(chat=>[chat.id,chat.latestId??null]));
        setConversationItems(apiConversations);
        setConversationCursor(
          workspace.conversationPage?.hasMore === true
            ? (workspace.conversationPage.cursor ?? null)
            : null,
        );
        setMessagesByChat(apiMessages);
        setPinnedConversationIds(
          Array.isArray(workspace.pinnedConversationIds)
            ? workspace.pinnedConversationIds.filter((conversationId) =>
                apiConversations.some(
                  (conversation) => conversation.id === conversationId,
                ),
              )
            : [],
        );
        setApiViewerId(workspace.viewer.id);
        if (workspace.profile) setViewerProfile(workspace.profile);
        setCustomer(backendAdapter.kind === "nestjs" && workspace.viewer.roles?.includes("customer") === true);
        setViewerIsAdmin(
          workspace.viewer.isAdmin === true ||
            workspace.viewer.role === "admin" ||
            workspace.viewer.role === "owner" ||
            workspace.viewer.roles?.some((role) =>
              ["admin", "owner"].includes(role),
            ) === true,
        );
        if (workspace.featureFlags) {
          setFeatureFlags((current) => ({
            ...current,
            ...workspace.featureFlags,
          }));
        }
        setLoadedMessageChatIds([]);
        setMessageCursorsByChat({});
        const notificationConversation = notificationConversationId
          ? apiConversations.find(
              (conversation) => conversation.id === notificationConversationId,
            )
          : undefined;
        setSelectedId(notificationConversation?.id ?? "");
        setMobileView(notificationConversation ? "chat" : "list");
        if (
          currentUrl.searchParams.has("conversation") ||
          currentUrl.searchParams.has("source")
        ) {
          currentUrl.searchParams.delete("conversation");
          currentUrl.searchParams.delete("source");
          window.history.replaceState(
            window.history.state,
            "",
            `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`,
          );
        }
        setDetailsOpen(false);
        setDataMode("api");
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setConversationItems([]);
          setMessagesByChat({});
          setPinnedConversationIds([]);
          setApiViewerId(null);
          setSelectedId("");
          setMobileView("list");
          setDetailsOpen(false);
          setWorkspaceError({
            kind: "unavailable",
            title: "Не удалось загрузить чаты",
            message:
              "Проверьте соединение и повторите загрузку DChat.",
          });
        }
      } finally {
        if (!controller.signal.aborted) setWorkspaceLoading(false);
      }
    };

    void loadWorkspace();
    return () => {
      controller.abort();
      unregister?.();
      resetReads();
    };
  }, [backendAdapter, workspaceLoadAttempt]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    if (
      mutingConversationIds.includes(selected.id) ||
      dataMode !== "api" ||
      selected.source !== "api" ||
      selected.id === emptyWorkspaceConversation.id
    ) {
      return;
    }
    const controller = new AbortController();
    void backendAdapter.getChatNotifications(selected.id, controller.signal)
      .then(async (response) => {
        if (!response.ok) return;
        const payload = (await response.json()) as {
          preferences?: {
            mode?: "all" | "mentions" | "muted";
            mutedUntil?: string | null;
          };
        };
        if (controller.signal.aborted || !payload.preferences) return;
        const mutedUntil = payload.preferences.mutedUntil
          ? Date.parse(payload.preferences.mutedUntil)
          : null;
        const muted =
          payload.preferences.mode === "muted" &&
          (mutedUntil === null || mutedUntil > Date.now());
        setConversationItems((current) =>
          current.map((conversation) =>
            conversation.id === selected.id
              ? { ...conversation, muted }
              : conversation,
          ),
        );
      })
      .catch((loadError) => {
        if (!(loadError instanceof DOMException && loadError.name === "AbortError")) {
          setToast("Не удалось загрузить настройки уведомлений чата");
        }
      });
    return () => controller.abort();
  }, [backendAdapter, dataMode, mutingConversationIds, selected.id, selected.source]);

  useEffect(() => {
    if (
      (readOnly && !backendAdapter.getTopic) ||
      pinBusyConversationIds.includes(selected.id) ||
      dataMode !== "api" ||
      selected.source !== "api" ||
      selected.id === emptyWorkspaceConversation.id
    ) {
      return;
    }
    const conversationId = selected.id;
    const controller = new AbortController();
    const pending = backendAdapter.getTopic
      ? backendAdapter.getTopic(conversationId, controller.signal)
      : fetch(
          `/api/conversations/${encodeURIComponent(conversationId)}/pin`,
          {
            credentials: "same-origin",
            cache: "no-store",
            headers: { accept: "application/json" },
            signal: controller.signal,
          },
        );
    void pending
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Pin API returned ${response.status}`);
        }
        const payload = (await response.json()) as {
          pin?: ConversationPin | null;
        };
        if (controller.signal.aborted) return;
        setPinnedMessagesByChat((current) => ({
          ...current,
          [conversationId]: payload.pin ?? null,
        }));
      })
      .catch((loadError) => {
        if (!(loadError instanceof DOMException && loadError.name === "AbortError")) {
          setPinnedMessagesByChat((current) => ({
            ...current,
            [conversationId]: null,
          }));
          setToast("Не удалось загрузить закреплённую тему");
        }
      });
    return () => controller.abort();
  }, [backendAdapter, dataMode, pinBusyConversationIds, readOnly, selected.id, selected.source]);

  const discardPendingMedia = useCallback(
    (media: PendingMedia | null = pendingMedia) => {
      if (!media) return;
      setPendingMedia((current) =>
        current?.clientNonce === media.clientNonce ? null : current,
      );
      if (dataMode !== "api" || !media.upload?.id) return;
      void (backendAdapter.mediaRequest ?? fetch)(`/api/media/${encodeURIComponent(media.upload.id)}`, {
        method: "DELETE",
        credentials: "same-origin",
        headers: { accept: "application/json" },
        keepalive: true,
      }).catch(() => undefined);
    },
    [backendAdapter, dataMode, pendingMedia],
  );

  const chooseConversation = (conversationId: string) => {
    setCallHistoryOpen(false);
    if (conversationId !== selected.id) {
      const clearedComposer =
        Boolean(draft.trim()) ||
        Boolean(recordingKind) ||
        Boolean(recordingRequestKind) ||
        Boolean(pendingMedia);
      mediaCaptureRequestRef.current += 1;
      discardRecordingRef.current = true;
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.stop();
      } else {
        mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
        setRecordingKind(null);
      }
      recordingConversationIdRef.current = null;
      setRecordingRequestKind(null);
      discardPendingMedia();
      setMediaError("");
      setDraft("");
      if (clearedComposer) {
        showToast(
          "Черновик и запись очищены, чтобы не отправить их в другой чат",
        );
      }
    }
    setSelectedId(conversationId);
    setMobileView("chat");
    setDetailsOpen(false);
    setMessageSearchOpen(false);
    setMessageQuery("");
    setReactionPickerFor(null);
    setComposerPickerOpen(false);
    setMessageMenu(null);
    setReplyingTo(null);
    setForwardingMessage(null);
    setReportingMessage(null);
    failedReadReceiptsRef.current.delete(conversationId);
  };

  const showToast = (message: string) => setToast(message);

  const updatePinnedConversationIds = async (nextConversationIds: string[]) => {
    if (readOnly && !backendAdapter.replacePinnedConversations) return;
    if (pinnedConversationsSaving) {
      throw new Error("Сохранение закреплённых чатов уже выполняется");
    }
    const availableIds = new Set(conversationItems.map((conversation) => conversation.id));
    const normalizedIds = Array.from(new Set(nextConversationIds)).filter(
      (conversationId) => availableIds.has(conversationId),
    );
    if (normalizedIds.length > 8) {
      throw new Error("Можно закрепить не больше восьми чатов");
    }

    setPinnedConversationsSaving(true);
    try {
      const response = backendAdapter.replacePinnedConversations
        ? await backendAdapter.replacePinnedConversations(normalizedIds)
        : await fetch("/api/pinned-conversations", {
            method: "PUT",
            credentials: "same-origin",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
            },
            body: JSON.stringify({ conversationIds: normalizedIds }),
          });
      const payload = (await response.json().catch(() => ({}))) as {
        pinnedConversationIds?: string[];
        error?: { message?: string };
      };
      if (!response.ok || !Array.isArray(payload.pinnedConversationIds)) {
        throw new Error(
          payload.error?.message || "Не удалось сохранить закреплённые чаты",
        );
      }
      setPinnedConversationIds(payload.pinnedConversationIds);
    } finally {
      setPinnedConversationsSaving(false);
    }
  };

  const toggleSelectedConversationPin = () => {
    if (!hasSelectedConversation || selected.source !== "api") return;
    const selectedIsPinned = pinnedConversationIds.includes(selected.id);
    const nextIds = selectedIsPinned
      ? pinnedConversationIds.filter((conversationId) => conversationId !== selected.id)
      : [...pinnedConversationIds, selected.id];
    void updatePinnedConversationIds(nextIds)
      .then(() =>
        showToast(selectedIsPinned ? "Чат откреплён" : "Чат закреплён"),
      )
      .catch((error) =>
        showToast(
          error instanceof Error
            ? error.message
            : "Не удалось обновить закреплённые чаты",
        ),
      );
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  };

  const openMessageMenu = (message: Message, x: number, y: number) => {
    const menuWidth = 224;
    const menuHeight = 270;
    setReactionPickerFor(null);
    setMessageMenu({
      messageId: message.id,
      x: Math.max(10, Math.min(x, window.innerWidth - menuWidth - 10)),
      y: Math.max(10, Math.min(y, window.innerHeight - menuHeight - 10)),
    });
  };

  const handleMessageContextMenu = (
    event: ReactMouseEvent<HTMLElement>,
    message: Message,
  ) => {
    event.preventDefault();
    messageMenuTriggerRef.current = event.currentTarget;
    openMessageMenu(message, event.clientX, event.clientY);
  };

  const handleMessageKeyDown = (
    event: KeyboardEvent<HTMLElement>,
    message: Message,
  ) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
      return;
    event.preventDefault();
    messageMenuTriggerRef.current = event.currentTarget;
    const rect = event.currentTarget.getBoundingClientRect();
    openMessageMenu(message, rect.left + rect.width / 2, rect.top + 32);
  };

  const startMessageLongPress = (
    event: ReactPointerEvent<HTMLElement>,
    message: Message,
  ) => {
    if (event.pointerType === "mouse" || event.button !== 0) return;
    if (
      event.target instanceof Element &&
      event.target.closest(
        'button, a, input, textarea, select, audio, video, [contenteditable="true"]',
      )
    ) {
      return;
    }
    messageMenuTriggerRef.current = event.currentTarget;
    clearLongPress();
    longPressOriginRef.current = { x: event.clientX, y: event.clientY };
    longPressTimerRef.current = window.setTimeout(() => {
      navigator.vibrate?.(18);
      openMessageMenu(message, event.clientX, event.clientY);
      longPressTimerRef.current = null;
    }, 540);
  };

  const moveMessageLongPress = (event: ReactPointerEvent<HTMLElement>) => {
    const origin = longPressOriginRef.current;
    if (
      origin &&
      Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 9
    ) {
      clearLongPress();
    }
  };

  const activeMenuMessage = messageMenu
    ? messages.find((message) => message.id === messageMenu.messageId) ?? null
    : null;

  const copyMessage = async (message: Message) => {
    if (!canCopyFromSelectedConversation) {
      showToast(
        selected.securityLevel === "restricted"
          ? "Копирование запрещено политикой restricted-чата"
          : "Копирование доступно только администраторам этого чата",
      );
      setMessageMenu(null);
      return;
    }
    const text = message.sticker
      ? `${message.sticker.emoji} ${message.sticker.label}`
      : message.text;
    try {
      await writeClipboardText(text);
      showToast("Сообщение скопировано");
    } catch {
      showToast("Не удалось получить доступ к буферу обмена");
    } finally {
      setMessageMenu(null);
    }
  };

  const scrollToPinnedMessage = () => {
    if (!selectedPinnedMessage) return;
    const target = document.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(selectedPinnedMessage.id)}"]`,
    );
    if (!target) {
      showToast("Закреплённая тема находится выше в истории");
      return;
    }
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.classList.add("is-highlighted");
    window.setTimeout(() => target.classList.remove("is-highlighted"), 1400);
  };

  const updatePinnedMessage = async (message: Message | null) => {
    if (
      !canManageSelectedPin ||
      selected.source !== "api" ||
      selected.id === emptyWorkspaceConversation.id ||
      pinBusyConversationIds.includes(selected.id)
    ) {
      return;
    }
    if (
      message &&
      (message.id.startsWith("local-") ||
        message.status === "pending" ||
        message.status === "failed" ||
        (message.recordStatus !== undefined &&
          message.recordStatus !== "visible" &&
          message.recordStatus !== "edited"))
    ) {
      showToast("Сначала дождитесь отправки сообщения");
      return;
    }
    const conversationId = selected.id;
    setPinBusyConversationIds((current) => [...current, conversationId]);
    setMessageMenu(null);
    try {
      const response = backendAdapter.setTopic
        ? await backendAdapter.setTopic(conversationId, message?.id ?? null)
        : await fetch(
            `/api/conversations/${encodeURIComponent(conversationId)}/pin`,
            {
              method: message ? "PUT" : "DELETE",
              credentials: "same-origin",
              headers: {
                accept: "application/json",
                ...(message ? { "content-type": "application/json" } : {}),
              },
              body: message ? JSON.stringify({ messageId: message.id }) : undefined,
            },
          );
      const payload = (await response.json().catch(() => ({}))) as {
        pin?: ConversationPin | null;
        error?: { message?: string };
      };
      if (!response.ok) {
        throw new Error(payload.error?.message || `Pin API returned ${response.status}`);
      }
      setPinnedMessagesByChat((current) => ({
        ...current,
        [conversationId]: payload.pin ?? null,
      }));
      showToast(
        message
          ? payload.pin
            ? "Тема закреплена"
            : "Сообщение уже недоступно для закрепления"
          : "Закрепление снято",
      );
    } catch (pinError) {
      showToast(
        pinError instanceof Error
          ? pinError.message
          : "Не удалось изменить закреплённую тему",
      );
    } finally {
      setPinBusyConversationIds((current) =>
        current.filter((id) => id !== conversationId),
      );
    }
  };

  const chooseReply = (message: Message) => {
    if (readOnly && !backendAdapter.sendMessage) return;
    setReplyingTo(message);
    setMessageMenu(null);
    setComposerPickerOpen(false);
    window.setTimeout(
      () => composerPickerRef.current?.querySelector("textarea")?.focus(),
      0,
    );
  };

  const beginForward = (message: Message) => {
    if (featureFlags.message_forwarding === false) {
      setMessageMenu(null);
      showToast("Пересылка отключена администратором пространства");
      return;
    }
    if (readOnly && (message.sticker || (!backendAdapter.mediaRequest && (message.media || message.attachment)))) {
      setMessageMenu(null);
      showToast("Пересылка этого сообщения пока недоступна");
      return;
    }
    if (
      message.id.startsWith("local-") ||
      message.status === "pending" ||
      message.status === "failed"
    ) {
      setMessageMenu(null);
      showToast("Сначала дождитесь успешной отправки исходного сообщения");
      return;
    }
    if (!canForwardFromSelectedConversation) {
      setMessageMenu(null);
      showToast(
        "Пересылка из этого чата запрещена политикой компании",
      );
      return;
    }
    setForwardingMessage(message);
    setMessageMenu(null);
  };

  const beginReport = (message: Message) => {
    setReportingMessage(message);
    setReportReason("spam");
    setReportDetails("");
    setMessageMenu(null);
  };

  const forwardMessageTo = async (conversation: Conversation) => {
    if (!forwardingMessage || messageActionPending) return;
    if (
      conversation.contour !== "internal" ||
      (conversation.securityLevel ?? "standard") !== "standard"
    ) {
      showToast("Этот чат не допускает пересылку по DLP-политике");
      return;
    }
    const sourceMessage = forwardingMessage;
    const clientNonce = crypto.randomUUID();
    const localId = `local-forward-${clientNonce}`;
    const optimistic: Message = {
      id: localId,
      author: displayUserName,
      initials: initialsFor(displayUserName),
      color: "blue",
      text: sourceMessage.text,
      sticker: sourceMessage.sticker,
      forwardedFrom: {
        id: sourceMessage.id,
        author: sourceMessage.author,
        text: sourceMessage.text,
      },
      time: formatMessageTime(new Date().toISOString()),
      own: true,
      status:
        dataMode === "api" && conversation.source === "api" ? "pending" : "read",
    };
    setMessagesByChat((current) => ({
      ...current,
      [conversation.id]: [...(current[conversation.id] ?? []), optimistic],
    }));
    setMessageActionPending(true);
    try {
      if (
        dataMode === "api" &&
        conversation.source === "api" &&
        !sourceMessage.id.startsWith("local-")
      ) {
        const response = backendAdapter.sendMessage
          ? await backendAdapter.sendMessage(conversation.id, {
              text: sourceMessage.text,
              clientNonce,
              forwardedFromId: sourceMessage.id,
              copyMedia: sourceMessage.media || sourceMessage.attachment ? true : undefined,
            })
          : await fetch(
              `/api/conversations/${encodeURIComponent(conversation.id)}/messages`,
              {
                method: "POST",
                credentials: "same-origin",
                headers: {
                  accept: "application/json",
                  "content-type": "application/json",
                },
                body: JSON.stringify({
                  text: sourceMessage.text,
                  forwardedFromId: sourceMessage.id,
                  clientNonce,
                }),
              },
            );
        if (!response.ok) {
          throw new Error(`Forward API returned ${response.status}`);
        }
        const payload = (await response.json()) as { message: ApiMessage };
        updateLocalMessage(conversation.id, localId, () => ({
          ...mapApiMessage(payload.message, apiViewerId ?? ""),
          own: true,
        }));
      }
      setConversationItems((current) =>
        current.map((item) =>
          item.id === conversation.id
            ? {
                ...item,
                preview: `Переслано · ${sourceMessage.text}`,
                time: optimistic.time,
              }
            : item,
        ),
      );
      setForwardingMessage(null);
      showToast(`Переслано в «${conversation.title}»`);
    } catch {
      updateLocalMessage(conversation.id, localId, (message) => ({
        ...message,
        status: "failed",
      }));
      showToast("Не удалось переслать сообщение");
    } finally {
      setMessageActionPending(false);
    }
  };

  const submitReport = async (event: FormEvent) => {
    event.preventDefault();
    if (!reportingMessage || messageActionPending) return;
    setMessageActionPending(true);
    try {
      if (
        dataMode === "api" &&
        selected.source === "api" &&
        !reportingMessage.id.startsWith("local-")
      ) {
        const clientNonce = crypto.randomUUID();
        const response = backendAdapter.reportMessage
          ? await backendAdapter.reportMessage(reportingMessage.id, {
              reason: reportReason,
              details: reportDetails.trim() || undefined,
              clientNonce,
            })
          : await fetch(
              `/api/messages/${encodeURIComponent(reportingMessage.id)}/report`,
              {
                method: "POST",
                credentials: "same-origin",
                headers: {
                  accept: "application/json",
                  "content-type": "application/json",
                },
                body: JSON.stringify({
                  reason: reportReason,
                  details: reportDetails.trim() || undefined,
                  clientNonce,
                }),
              },
            );
        if (!response.ok) {
          throw new Error(`Report API returned ${response.status}`);
        }
      }
      setReportingMessage(null);
      setReportDetails("");
      showToast("Жалоба передана модераторам и записана в аудит");
    } catch {
      showToast("Не удалось отправить жалобу");
    } finally {
      setMessageActionPending(false);
    }
  };

  const addInviteEmail = () => {
    const email = inviteEmail.trim().toLocaleLowerCase("en");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setNewChatSearchError("Введите корректный email приглашённого.");
      return;
    }
    if (
      inviteEmails.includes(email) ||
      selectedNewChatUsers.some((user) => user.email?.toLocaleLowerCase() === email)
    ) {
      setNewChatSearchError("Этот участник уже добавлен.");
      return;
    }
    setInviteEmails((current) => [...current, email]);
    setInviteEmail("");
    setNewChatSearchError(null);
  };

  const toggleNewChatUser = (user: ApiUser) => {
    setSelectedNewChatUsers((current) =>
      current.some((selectedUser) => selectedUser.id === user.id)
        ? current.filter((selectedUser) => selectedUser.id !== user.id)
        : [...current, user],
    );
    setUserSearchResults((current) =>
      current.filter((result) => result.id !== user.id),
    );
    setNewChatUserQuery("");
    setNewChatSearchError(null);
  };

  const closeRecorderStream = () => {
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
    if (recorderVideoRef.current) recorderVideoRef.current.srcObject = null;
  };

  const startMediaRecording = async (kind: "voice" | "video") => {
    if (recordingKind || recordingRequestKind || mediaUploading) return;
    if (!hasSelectedConversation || selected.canPost === false) {
      setMediaError("В этом чате отправка сообщений отключена.");
      return;
    }
    if (
      (kind === "voice" && voiceDisabled) ||
      (kind === "video" && videoDisabled)
    ) {
      setMediaError(
        kind === "video"
          ? "Видеосообщения отключены администратором пространства."
          : "Голосовые сообщения отключены администратором пространства.",
      );
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setMediaError(
        "Запись недоступна в этом браузере. Используйте HTTPS и актуальную версию Chrome, Edge или Safari.",
      );
      return;
    }
    setMediaError("");
    discardPendingMedia();
    discardRecordingRef.current = false;
    const captureRequestId = mediaCaptureRequestRef.current + 1;
    mediaCaptureRequestRef.current = captureRequestId;
    const conversationId = selected.id;
    recordingConversationIdRef.current = conversationId;
    setRecordingRequestKind(kind);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video:
          kind === "video"
            ? {
                facingMode: "user",
                width: { ideal: 720, max: 1080 },
                height: { ideal: 720, max: 1080 },
                aspectRatio: { ideal: 1 },
                frameRate: { ideal: 24, max: 30 },
              }
             : false,
      });
      if (mediaCaptureRequestRef.current !== captureRequestId) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mediaStreamRef.current = stream;
      mediaChunksRef.current = [];
      const mimeType = preferredRecorderMime(kind);
      const recorder = new MediaRecorder(
        stream,
        mimeType
          ? {
              mimeType,
              ...(kind === "video"
                ? { videoBitsPerSecond: 1_400_000 }
                : { audioBitsPerSecond: 96_000 }),
            }
          : undefined,
      );
      mediaRecorderRef.current = recorder;
      recordingStartedAtRef.current = Date.now();
      setRecordingSeconds(0);

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) mediaChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        setMediaError("Запись прервана устройством. Попробуйте ещё раз.");
      };
      recorder.onstop = () => {
        const durationMs = Math.max(0, Date.now() - recordingStartedAtRef.current);
        const chunks = mediaChunksRef.current;
        mediaRecorderRef.current = null;
        mediaChunksRef.current = [];
        closeRecorderStream();
        setRecordingKind(null);
        recordingConversationIdRef.current = null;
        if (discardRecordingRef.current) {
          discardRecordingRef.current = false;
          return;
        }
        const blob = new Blob(chunks, {
          type:
            recorder.mimeType ||
            mimeType ||
            (kind === "voice" ? "audio/webm" : "video/webm"),
        });
        if (blob.size === 0) {
          setMediaError(
            "Камера не передала данные. Проверьте разрешение на запись и повторите.",
          );
          return;
        }
        setPendingMedia({
          conversationId,
          kind,
          blob,
          url: URL.createObjectURL(blob),
          durationMs,
          mimeType: blob.type,
          clientNonce: crypto.randomUUID(),
        });
      };
      recorder.start(1_000);
      setRecordingKind(kind);
      setRecordingRequestKind(null);
    } catch (error) {
      if (mediaCaptureRequestRef.current !== captureRequestId) return;
      mediaRecorderRef.current = null;
      closeRecorderStream();
      recordingConversationIdRef.current = null;
      setRecordingKind(null);
      setRecordingRequestKind(null);
      const name =
        error && typeof error === "object" && "name" in error
          ? String(error.name)
          : "";
      setMediaError(
        name === "NotAllowedError"
          ? "Разрешите DChat доступ к микрофону и камере в настройках сайта."
          : name === "NotFoundError"
            ? "Микрофон или камера не найдены."
            : "Не удалось начать запись. Проверьте устройства и повторите.",
      );
    }
  };

  const stopMediaRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.requestData();
      } catch {
        // Safari can reject requestData while it is already flushing on stop.
      }
      recorder.stop();
    }
  };

  const cancelMediaRecording = () => {
    discardRecordingRef.current = true;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    } else {
      mediaCaptureRequestRef.current += 1;
      closeRecorderStream();
      setRecordingKind(null);
      setRecordingRequestKind(null);
      recordingConversationIdRef.current = null;
    }
  };

  const appendMediaMessage = (conversationId: string, message: Message) => {
    setMessagesByChat((current) => ({
      ...current,
      [conversationId]: readOnly?mergeHistory(current[conversationId]??[],[message]):[
        ...(current[conversationId] ?? []).filter(
          (currentMessage) => currentMessage.id !== message.id,
        ),
        message,
      ],
    }));
    setConversationItems((current) =>
      current.map((conversation) =>
        conversation.id === conversationId
          ? {
              ...conversation,
              preview:
                message.attachment
                  ? `📎 ${message.attachment.name}`
                  : message.media?.kind === "video"
                  ? "Видеосообщение"
                  : "Голосовое сообщение",
              time: message.time,
            }
          : conversation,
      ),
    );
  };

  const uploadPendingMedia = async () => {
    if (!pendingMedia || mediaUploading) return;
    if (!hasSelectedConversation || selected.canPost === false) {
      setMediaError("В этом чате отправка сообщений отключена.");
      return;
    }
    const media = pendingMedia;
    if (media.conversationId !== selected.id) {
      setMediaError(
        "Эта запись относится к другому чату и не может быть отправлена здесь.",
      );
      return;
    }
    const conversationId = selected.id;
    let mediaUpload = media.upload;
    setMediaUploading(true);
    setMediaError("");
    try {
      if (dataMode === "api" && selected.source === "api") {
        if (!mediaUpload) {
          const formData = new FormData();
          const extension = recorderFileExtension(media.mimeType, media.kind);
          formData.append(
            "file",
            media.blob,
            `dchat-${media.kind}-${media.clientNonce}.${extension}`,
          );
          formData.append(
            "purpose",
            media.kind === "video" ? "video-message" : "voice",
          );
          formData.append("durationMs", String(Math.max(1, media.durationMs)));
          const uploadResponse = await (backendAdapter.mediaRequest ?? fetch)(
            `/api/conversations/${encodeURIComponent(conversationId)}/media`,
            {
              method: "POST",
              credentials: "same-origin",
              headers: { accept: "application/json" },
              body: formData,
            },
          );
          const uploadPayload = (await uploadResponse
            .json()
            .catch(() => ({}))) as {
            upload?: {
              id: string;
              url: string;
              mimeType?: string;
            };
            error?: { message?: string };
          };
          if (!uploadResponse.ok || !uploadPayload.upload) {
            throw new Error(
              uploadPayload.error?.message ||
                `Upload API returned ${uploadResponse.status}`,
            );
          }
          mediaUpload = {
            id: uploadPayload.upload.id,
            url: uploadPayload.upload.url,
            mimeType: uploadPayload.upload.mimeType || media.mimeType,
          };
          const retainedUpload = mediaUpload;
          setPendingMedia((current) =>
            current?.clientNonce === media.clientNonce
              ? { ...current, upload: retainedUpload }
              : current,
          );
        }
        const messageResponse = backendAdapter.sendMessage
          ? await backendAdapter.sendMessage(conversationId, {
              kind: media.kind, text: "", clientNonce: media.clientNonce, mediaId: mediaUpload.id,
              replyToId: replyingTo && !replyingTo.id.startsWith("local-") ? replyingTo.id : undefined,
            })
          : await fetch(
          `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
            },
            body: JSON.stringify({
              kind: media.kind,
              mediaId: mediaUpload.id,
              clientNonce: media.clientNonce,
              replyToId:
                replyingTo && !replyingTo.id.startsWith("local-")
                  ? replyingTo.id
                  : undefined,
            }),
          },
        );
        const payload = (await messageResponse.json().catch(() => ({}))) as {
          message?: ApiMessage;
          error?: { message?: string };
        };
        if (!messageResponse.ok || !payload.message) {
          throw new Error(
            payload.error?.message ||
              `Media message API returned ${messageResponse.status}`,
          );
        }
        appendMediaMessage(
          conversationId,
          mapApiMessage(payload.message, apiViewerId ?? ""),
        );
      } else {
        appendMediaMessage(conversationId, {
          id: `local-media-${media.clientNonce}`,
          author: displayUserName,
          initials: initialsFor(displayUserName),
          color: "blue",
          text:
            media.kind === "video"
              ? "Видеосообщение"
              : "Голосовое сообщение",
          time: formatMessageTime(new Date().toISOString()),
          own: true,
          status: "read",
          replyTo: replyingTo
            ? {
                id: replyingTo.id,
                author: replyingTo.author,
                text: replyingTo.text,
              }
            : undefined,
          media: {
            kind: media.kind,
            url: (() => {
              const url = URL.createObjectURL(media.blob);
              localMessageBlobUrlsRef.current.add(url);
              return url;
            })(),
            durationMs: media.durationMs,
            mimeType: media.mimeType,
          },
        });
      }
      setPendingMedia((current) =>
        current?.clientNonce === media.clientNonce ? null : current,
      );
      setReplyingTo(null);
      showToast(
        media.kind === "video"
          ? "Видеосообщение отправлено"
          : "Голосовое сообщение отправлено",
      );
    } catch (error) {
      if (mediaUpload) {
        const retainedUpload = mediaUpload;
        setPendingMedia((current) =>
          current?.clientNonce === media.clientNonce
            ? { ...current, upload: retainedUpload }
            : current,
        );
      }
      const message = uploadErrorMessage(
        error,
        "Не удалось отправить запись. Проверьте соединение и повторите попытку",
      );
      setMediaError(
        `${message}. Запись сохранена в предпросмотре — отправку можно повторить.`,
      );
    } finally {
      setMediaUploading(false);
    }
  };

  const selectAttachment = async (file: File) => {
    if (file.size < 1 || file.size > 100 * 1024 * 1024) {
      setMediaError("Размер файла должен быть от 1 байта до 100 МБ.");
      return;
    }
    discardPendingMedia();
    setAttachmentProcessing(file.type.startsWith("image/"));
    setPendingAttachment({
      conversationId: selected.id,
      file,
      originalFile: file,
      sendMode: "original",
    });
    setMediaError("");
    if (file.type.startsWith("image/")) {
      try {
        const compressedFile = await compressedChatImage(file);
        if (compressedFile) {
          setPendingAttachment((current) =>
            current?.originalFile === file
              ? {
                  ...current,
                  file: compressedFile,
                  compressedFile,
                  sendMode: "compressed",
                }
              : current,
          );
        }
      } catch {
        // An original upload remains available when this browser cannot decode
        // the source image for client-side compression.
      } finally {
        setAttachmentProcessing(false);
      }
    }
  };

  const uploadPendingAttachment = async () => {
    if (
      !pendingAttachment ||
      attachmentUploading ||
      selected.canPost === false
    ) {
      return;
    }
    const attachment = pendingAttachment;
    if (attachment.conversationId !== selected.id) {
      setMediaError(
        "Этот файл выбран в другом чате. Удалите его и прикрепите заново.",
      );
      return;
    }
    const conversationId = selected.id;
    const clientNonce = crypto.randomUUID();
    const caption = draft.trim();
    let uploadedMediaId: string | null = null;
    setAttachmentUploading(true);
    setMediaError("");
    try {
      if (dataMode === "api" && selected.source === "api") {
        const uploadFile = normalizedUploadFile(attachment.file);
        const formData = new FormData();
        formData.append("file", uploadFile, uploadFile.name);
        formData.append("purpose", "attachment");
        const uploadResponse = await (backendAdapter.mediaRequest ?? fetch)(
          `/api/conversations/${encodeURIComponent(conversationId)}/media`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { accept: "application/json" },
            body: formData,
          },
        );
        const uploadPayload = (await uploadResponse.json().catch(() => ({}))) as {
          upload?: {
            id: string;
            url: string;
            fileName: string;
            mimeType: string;
            size: number;
          };
          error?: { message?: string };
        };
        if (!uploadResponse.ok || !uploadPayload.upload) {
          throw new Error(
            uploadPayload.error?.message ||
              `Upload API returned ${uploadResponse.status}`,
          );
        }
        uploadedMediaId = uploadPayload.upload.id;
        const messageResponse = backendAdapter.sendMessage
          ? await backendAdapter.sendMessage(conversationId, {
              kind: "file", text: caption || attachment.file.name, clientNonce, mediaId: uploadPayload.upload.id,
              replyToId: replyingTo && !replyingTo.id.startsWith("local-") ? replyingTo.id : undefined,
            })
          : await fetch(
          `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
            },
            body: JSON.stringify({
              kind: "file",
              text: caption || attachment.file.name,
              mediaId: uploadPayload.upload.id,
              clientNonce,
              replyToId:
                replyingTo && !replyingTo.id.startsWith("local-")
                  ? replyingTo.id
                  : undefined,
            }),
          },
        );
        const messagePayload = (await messageResponse.json().catch(() => ({}))) as {
          message?: ApiMessage;
          error?: { message?: string };
        };
        if (!messageResponse.ok || !messagePayload.message) {
          throw new Error(
            messagePayload.error?.message ||
              `Media message API returned ${messageResponse.status}`,
          );
        }
        appendMediaMessage(
          conversationId,
          mapApiMessage(messagePayload.message, apiViewerId ?? ""),
        );
      } else {
        const uploadFile = normalizedUploadFile(attachment.file);
        const url = URL.createObjectURL(uploadFile);
        localMessageBlobUrlsRef.current.add(url);
        appendMediaMessage(conversationId, {
          id: `local-file-${clientNonce}`,
          author: displayUserName,
          initials: initialsFor(displayUserName),
          color: "blue",
          text: caption || attachment.file.name,
          time: formatMessageTime(new Date().toISOString()),
          own: true,
          status: "read",
          replyTo: replyingTo
            ? {
                id: replyingTo.id,
                author: replyingTo.author,
                text: replyingTo.text,
              }
            : undefined,
          attachment: {
            id: `local-file-${clientNonce}`,
            url,
            name: attachment.file.name,
            meta: `${formatFileSize(uploadFile.size)} · ${
              uploadFile.type.split("/").at(-1)?.toLocaleUpperCase("ru") ||
              "ФАЙЛ"
            }`,
            kind: attachmentKind(uploadFile.type),
            mimeType: uploadFile.type,
            size: uploadFile.size,
          },
        });
      }
      setPendingAttachment(null);
      setReplyingTo(null);
      setDraft("");
      showToast("Файл отправлен");
    } catch (error) {
      if (uploadedMediaId) {
        void (backendAdapter.mediaRequest ?? fetch)(`/api/media/${encodeURIComponent(uploadedMediaId)}`, {
          method: "DELETE",
          credentials: "same-origin",
          headers: { accept: "application/json" },
          keepalive: true,
        }).catch(() => undefined);
      }
      setMediaError(
        uploadErrorMessage(
          error,
          "Не удалось отправить файл. Проверьте соединение и повторите попытку.",
        ),
      );
    } finally {
      setAttachmentUploading(false);
    }
  };

  const toggleCallMuted = () => {
    const nextMuted = !callMuted;
    callStreamRef.current
      ?.getAudioTracks()
      .forEach((track) => (track.enabled = !nextMuted));
    setCallMuted(nextMuted);
  };

  const toggleCallCamera = () => {
    const nextOff = !callCameraOff;
    callStreamRef.current
      ?.getVideoTracks()
      .forEach((track) => (track.enabled = !nextOff));
    setCallCameraOff(nextOff);
  };

  const switchCallDevice = async (
    kind: "audioinput" | "videoinput" | "audiooutput",
    deviceId: string,
  ) => {
    if (kind === "audiooutput") {
      setSelectedSpeakerId(deviceId);
      return;
    }
    try {
      const isAudio = kind === "audioinput";
      const replacementStream = await navigator.mediaDevices.getUserMedia({
        audio: isAudio
          ? {
              deviceId: { exact: deviceId },
              echoCancellation: true,
              noiseSuppression:
                viewerProfile?.settings.callNoiseSuppression ?? true,
              autoGainControl: viewerProfile?.settings.callAutoGain ?? true,
            }
          : false,
        video: isAudio
          ? false
          : {
              deviceId: { exact: deviceId },
              width: {
                ideal:
                  viewerProfile?.settings.callHdVideo === false ? 960 : 1280,
              },
              height: {
                ideal:
                  viewerProfile?.settings.callHdVideo === false ? 540 : 720,
              },
            },
      });
      const nextTrack = isAudio
        ? replacementStream.getAudioTracks()[0]
        : replacementStream.getVideoTracks()[0];
      if (!nextTrack) throw new Error("Media track is unavailable");
      const localStream = callStreamRef.current;
      const previousTrack = isAudio
        ? localStream?.getAudioTracks()[0]
        : localStream?.getVideoTracks()[0];
      const sender = callPeerRef.current
        ?.getSenders()
        .find((candidate) => candidate.track?.kind === nextTrack.kind);
      if (sender) await sender.replaceTrack(nextTrack);
      if (localStream) {
        if (previousTrack) localStream.removeTrack(previousTrack);
        localStream.addTrack(nextTrack);
      }
      previousTrack?.stop();
      replacementStream
        .getTracks()
        .filter((track) => track !== nextTrack)
        .forEach((track) => track.stop());
      if (isAudio) {
        setSelectedMicId(deviceId);
        nextTrack.enabled = !callMuted;
      } else {
        setSelectedCameraId(deviceId);
        nextTrack.enabled = !callCameraOff;
        if (!callScreenSharing && callVideoRef.current && localStream) {
          callVideoRef.current.srcObject = localStream;
        }
      }
      showToast(isAudio ? "Микрофон переключён" : "Камера переключена");
      void refreshMediaDevices();
    } catch {
      setCallError(
        kind === "audioinput"
          ? "Не удалось переключить микрофон."
          : "Не удалось переключить камеру.",
      );
    }
  };

  const stopScreenShare = async () => {
    const screenTrack = callScreenTrackRef.current;
    const cameraTrack = callStreamRef.current?.getVideoTracks()[0] ?? null;
    const sender = callPeerRef.current
      ?.getSenders()
      .find((candidate) => candidate.track?.kind === "video");
    if (sender && cameraTrack) await sender.replaceTrack(cameraTrack);
    callScreenTrackRef.current = null;
    setCallScreenSharing(false);
    if (callVideoRef.current && callStreamRef.current) {
      callVideoRef.current.srcObject = callStreamRef.current;
    }
    screenTrack?.stop();
  };

  const toggleScreenShare = async () => {
    if (callMode !== "video" || !navigator.mediaDevices?.getDisplayMedia) return;
    if (callScreenSharing) {
      await stopScreenShare();
      return;
    }
    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30, max: 30 } },
        audio: false,
      });
      const screenTrack = displayStream.getVideoTracks()[0];
      if (!screenTrack) throw new Error("Display track is unavailable");
      const sender = callPeerRef.current
        ?.getSenders()
        .find((candidate) => candidate.track?.kind === "video");
      if (sender) await sender.replaceTrack(screenTrack);
      callScreenTrackRef.current = screenTrack;
      setCallScreenSharing(true);
      if (callVideoRef.current) {
        callVideoRef.current.srcObject = new MediaStream([screenTrack]);
      }
      screenTrack.addEventListener(
        "ended",
        () => {
          if (callScreenTrackRef.current === screenTrack) {
            void stopScreenShare();
          }
        },
        { once: true },
      );
    } catch (error) {
      const name =
        error && typeof error === "object" && "name" in error
          ? String(error.name)
          : "";
      if (name !== "NotAllowedError") {
        setCallError("Не удалось начать демонстрацию экрана.");
      }
    }
  };

  const toggleCallFullscreen = async () => {
    const card = callCardRef.current;
    if (!card) return;
    try {
      if (document.fullscreenElement === card) {
        await document.exitFullscreen();
      } else {
        await card.requestFullscreen();
      }
    } catch {
      setCallError("Полноэкранный режим недоступен в этом браузере.");
    }
  };

  const resetCallState = useCallback(() => {
    callAttemptRef.current += 1;
    callScreenTrackRef.current?.stop();
    callScreenTrackRef.current = null;
    callPeerRef.current?.close();
    callPeerRef.current = null;
    callRemoteStreamRef.current?.getTracks().forEach((track) => track.stop());
    callRemoteStreamRef.current = null;
    callStreamRef.current?.getTracks().forEach((track) => track.stop());
    callStreamRef.current = null;
    if (callVideoRef.current) callVideoRef.current.srcObject = null;
    if (callRemoteVideoRef.current) callRemoteVideoRef.current.srcObject = null;
    if (callRemoteAudioRef.current) callRemoteAudioRef.current.srcObject = null;
    callSessionRef.current = null;
    callParticipantsRef.current = [];
    callCursorRef.current = "";
    callOfferSentRef.current = false;
    callIceRestartedRef.current = false;
    callPendingIceRef.current = [];
    callEndingRef.current = false;
    setCallSession(null);
    setCallParticipants([]);
    setCallConnected(false);
    setCallSeconds(0);
    setCallScreenSharing(false);
    setCallDevicePanelOpen(false);
    setCallRelayAvailable(false);
    setCallQuality({
      label: "connecting",
      latencyMs: null,
      packetLoss: null,
    });
    setCallMode(null);
  }, []);

  const applyCallBundle = useCallback((bundle: ApiCallBundle) => {
    callSessionRef.current = bundle.call;
    callParticipantsRef.current = bundle.participants;
    callCursorRef.current = bundle.cursor ?? "";
    const nextIceConfig = bundle.iceConfig ?? {
      iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }],
    };
    callIceConfigRef.current = nextIceConfig;
    setCallRelayAvailable(
      (nextIceConfig.iceServers ?? []).some((server) => {
        const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
        return urls.some((url) => url.startsWith("turn:") || url.startsWith("turns:"));
      }),
    );
    setCallSession(bundle.call);
    setCallParticipants(bundle.participants);
    setCallMode(bundle.call.mode);
  }, []);

  const endCall = useCallback(
    (notifyServer = true) => {
      const activeCall = callSessionRef.current;
      if (callEndingRef.current) return;
      callEndingRef.current = true;
      if (notifyServer && activeCall && dataMode === "api") {
        void fetch(
          `/api/calls/${encodeURIComponent(activeCall.id)}/end`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
            },
            body: "{}",
            keepalive: true,
          },
        ).catch(() => undefined);
      }
      resetCallState();
    },
    [dataMode, resetCallState],
  );
  useEffect(() => {
    endCallRef.current = () => endCall();
    return () => {
      endCallRef.current = () => undefined;
    };
  }, [endCall]);

  useEffect(() => {
    if (dataMode !== "api") return;
    const endActiveCallOnPageHide = () => {
      const activeCall = callSessionRef.current;
      if (!activeCall) return;
      void fetch(`/api/calls/${encodeURIComponent(activeCall.id)}/end`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: "{}",
        keepalive: true,
      }).catch(() => undefined);
    };
    window.addEventListener("pagehide", endActiveCallOnPageHide);
    return () => window.removeEventListener("pagehide", endActiveCallOnPageHide);
  }, [dataMode]);

  const beginCall = async (mode: "audio" | "video", target = selected) => {
    if (callMode) return;
    const activeMembers = target.members?.filter((member) => member.status !== "disabled") ?? [];
    if (featureFlags.calls === false || dataMode !== "api" || target.source !== "api" || target.kind === "channel" || activeMembers.length !== 2) {
      showToast(target.id === selected.id ? callUnavailableLabel || "Звонок сейчас недоступен" : "В этом чате сейчас нельзя начать звонок");
      return;
    }
    if (target.id !== selected.id || callHistoryOpen) chooseConversation(target.id);
    setCallStatus("requesting");
    setCallError("");
    setCallSeconds(0);
    setCallMuted(false);
    setCallCameraOff(mode !== "video");
    setCallConnected(false);
    setCallMode(mode);
    const attemptId = callAttemptRef.current + 1;
    callAttemptRef.current = attemptId;

    try {
      await prepareCallMedia(mode);
      if (callAttemptRef.current !== attemptId) return;
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(target.id)}/calls`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            mode,
            clientNonce: crypto.randomUUID(),
          }),
        },
      );
      const payload = (await response.json().catch(() => ({}))) as
        | ApiCallBundle
        | { error?: { message?: string } };
      if (callAttemptRef.current !== attemptId) {
        if ("call" in payload) {
          void fetch(`/api/calls/${encodeURIComponent(payload.call.id)}/end`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: "{}",
            keepalive: true,
          }).catch(() => undefined);
        }
        return;
      }
      if (!response.ok || !("call" in payload)) {
        throw new Error(
          "error" in payload && payload.error?.message
            ? payload.error.message
            : `Call API returned ${response.status}`,
        );
      }
      let bundle = payload;
      const viewerParticipant = bundle.participants.find(
        (participant) => participant.userId === apiViewerId,
      );
      if (
        bundle.call.createdBy !== apiViewerId &&
        viewerParticipant?.state === "invited"
      ) {
        const joinResponse = await fetch(
          `/api/calls/${encodeURIComponent(bundle.call.id)}/join`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
            },
            body: "{}",
          },
        );
        const joinPayload = (await joinResponse.json().catch(() => ({}))) as
          | ApiCallBundle
          | { error?: { message?: string } };
        if (!joinResponse.ok || !("call" in joinPayload)) {
          throw new Error(
            "error" in joinPayload && joinPayload.error?.message
              ? joinPayload.error.message
              : "Не удалось присоединиться к звонку",
          );
        }
        bundle = joinPayload;
      }
      applyCallBundle(bundle);
      setIncomingCall(null);
      setCallStatus("ready");
    } catch (error) {
      callStreamRef.current?.getTracks().forEach((track) => track.stop());
      callStreamRef.current = null;
      setCallStatus("error");
      setCallError(
        error instanceof Error
          ? error.name === "NotAllowedError" ||
            error.name === "NotFoundError" ||
            error.name === "NotReadableError" ||
            error.message.startsWith("Откройте DChat")
            ? describeCallMediaError(error, mode)
            : error.message
          : "Не удалось начать звонок.",
      );
    }
  };

  const acceptIncomingCall = async (bundle: ApiCallBundle) => {
    if (callMode) return;
    setSelectedId(bundle.call.conversationId);
    setMobileView("chat");
    setCallStatus("requesting");
    setCallError("");
    setCallSeconds(0);
    setCallMuted(false);
    setCallCameraOff(bundle.call.mode !== "video");
    setCallConnected(false);
    setCallMode(bundle.call.mode);
    const attemptId = callAttemptRef.current + 1;
    callAttemptRef.current = attemptId;
    try {
      await prepareCallMedia(bundle.call.mode);
      if (callAttemptRef.current !== attemptId) return;
      const response = await fetch(
        `/api/calls/${encodeURIComponent(bundle.call.id)}/join`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: "{}",
        },
      );
      const payload = (await response.json().catch(() => ({}))) as
        | ApiCallBundle
        | { error?: { message?: string } };
      if (callAttemptRef.current !== attemptId) return;
      if (!response.ok || !("call" in payload)) {
        throw new Error(
          "error" in payload && payload.error?.message
            ? payload.error.message
            : "Не удалось принять звонок",
        );
      }
      applyCallBundle(payload);
      setIncomingCall(null);
      setCallStatus("ready");
    } catch (error) {
      callStreamRef.current?.getTracks().forEach((track) => track.stop());
      callStreamRef.current = null;
      setCallStatus("error");
      setCallError(
        error instanceof Error
          ? error.name === "NotAllowedError" ||
            error.name === "NotFoundError" ||
            error.name === "NotReadableError" ||
            error.message.startsWith("Откройте DChat")
            ? describeCallMediaError(error, bundle.call.mode)
            : error.message
          : "Не удалось принять звонок.",
      );
    }
  };

  const declineIncomingCall = async (bundle: ApiCallBundle) => {
    setIncomingCall(null);
    await fetch(`/api/calls/${encodeURIComponent(bundle.call.id)}/end`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: "{}",
    }).catch(() => undefined);
  };

  const postCallSignal = useCallback(
    async (
      type: "offer" | "answer" | "ice",
      payload: Record<string, unknown>,
      toUserId: string,
    ) => {
      const activeCall = callSessionRef.current;
      if (!activeCall) return;
      const response = await fetch(
        `/api/calls/${encodeURIComponent(activeCall.id)}/signals`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({ type, payload, toUserId }),
        },
      );
      if (!response.ok) {
        throw new Error(`Signal API returned ${response.status}`);
      }
    },
    [],
  );

  const ensurePeerConnection = useCallback((): RTCPeerConnection | null => {
    if (callPeerRef.current) return callPeerRef.current;
    const localStream = callStreamRef.current;
    const activeCall = callSessionRef.current;
    const remoteParticipant = callParticipantsRef.current.find(
      (participant) => participant.userId !== apiViewerId,
    );
    if (!localStream || !activeCall || !remoteParticipant) return null;

    const peer = new RTCPeerConnection({
      ...callIceConfigRef.current,
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
      iceCandidatePoolSize: 4,
    });
    localStream.getTracks().forEach((track) => peer.addTrack(track, localStream));
    peer.onicecandidate = (event) => {
      if (!event.candidate) return;
      const candidate = event.candidate.toJSON();
      void postCallSignal(
        "ice",
        {
          candidate: candidate.candidate ?? "",
          sdpMid: candidate.sdpMid ?? null,
          sdpMLineIndex: candidate.sdpMLineIndex ?? null,
          usernameFragment: candidate.usernameFragment ?? null,
        },
        remoteParticipant.userId,
      ).catch(() => setCallError("Не удалось передать ICE-кандидат."));
    };
    peer.ontrack = (event) => {
      const stream =
        event.streams[0] ??
        callRemoteStreamRef.current ??
        new MediaStream();
      if (!event.streams[0]) stream.addTrack(event.track);
      callRemoteStreamRef.current = stream;
      if (activeCall.mode === "video" && callRemoteVideoRef.current) {
        callRemoteVideoRef.current.srcObject = stream;
        void callRemoteVideoRef.current.play().catch(() => undefined);
      }
      if (activeCall.mode === "audio" && callRemoteAudioRef.current) {
        callRemoteAudioRef.current.srcObject = stream;
        void callRemoteAudioRef.current.play().catch(() => undefined);
      }
    };
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "connected") {
        setCallConnected(true);
        setCallError("");
      } else if (peer.connectionState === "failed") {
        setCallConnected(false);
        if (
          activeCall.createdBy === apiViewerId &&
          !callIceRestartedRef.current &&
          remoteParticipant.state === "joined"
        ) {
          callIceRestartedRef.current = true;
          setCallError("Переподключаем защищённый медиаканал…");
          void (async () => {
            peer.restartIce();
            const offer = await peer.createOffer({ iceRestart: true });
            await peer.setLocalDescription(offer);
            await postCallSignal(
              "offer",
              { sdp: offer.sdp ?? "" },
              remoteParticipant.userId,
            );
          })().catch(() => {
            setCallStatus("error");
            setCallError(
              "Медиаканал не установлен. Проверьте TURN и доступ браузера к сети.",
            );
          });
        } else {
          setCallStatus("error");
          setCallError(
            "Медиаканал не установлен. Проверьте TURN и доступ браузера к сети.",
          );
        }
      } else if (peer.connectionState === "closed") {
        setCallConnected(false);
      } else if (peer.connectionState === "disconnected") {
        setCallConnected(false);
      }
    };
    callPeerRef.current = peer;
    return peer;
  }, [apiViewerId, postCallSignal]);

  useEffect(() => {
    if (
      dataMode !== "api" ||
      !apiViewerId ||
      callMode ||
      featureFlags.calls === false
    ) {
      return;
    }
    let cancelled = false;
    let busy = false;
    const refreshIncoming = async () => {
      if (busy || document.visibilityState === "hidden") return;
      busy = true;
      try {
        const response = await fetch("/api/calls/active", {
          credentials: "same-origin",
          cache: "no-store",
          headers: { accept: "application/json" },
        });
        if (!response.ok) return;
        const payload = (await response.json()) as {
          calls?: ApiCallBundle[];
        };
        const activeCalls = payload.calls ?? [];
        const nextIncoming =
          activeCalls.find(
            (bundle) =>
              bundle.call.createdBy !== apiViewerId &&
              bundle.call.status === "ringing" &&
              bundle.participants.some(
                (participant) =>
                  participant.userId === apiViewerId &&
                  participant.state === "invited",
              ),
          ) ?? null;
        if (!cancelled) setIncomingCall(nextIncoming);
        const staleCalls = activeCalls.filter(
          (bundle) => bundle.call.id !== nextIncoming?.call.id,
        );
        for (const bundle of staleCalls) {
          if (reconciledCallIdsRef.current.has(bundle.call.id)) continue;
          reconciledCallIdsRef.current.add(bundle.call.id);
          if (
            !cancelled &&
            !reportedStaleCallIdsRef.current.has(bundle.call.id)
          ) {
            reportedStaleCallIdsRef.current.add(bundle.call.id);
            setToast(
              "Завершаем незакрытый звонок после обновления страницы…",
            );
          }
          try {
            const endResponse = await fetch(
              `/api/calls/${encodeURIComponent(bundle.call.id)}/end`,
              {
                method: "POST",
                credentials: "same-origin",
                headers: {
                  accept: "application/json",
                  "content-type": "application/json",
                },
                body: "{}",
                keepalive: true,
              },
            );
            if (
              !endResponse.ok &&
              endResponse.status !== 404 &&
              endResponse.status !== 410
            ) {
              throw new Error(`Call end API returned ${endResponse.status}`);
            }
          } catch {
            reconciledCallIdsRef.current.delete(bundle.call.id);
          }
        }
      } finally {
        busy = false;
      }
    };
    void refreshIncoming();
    const timer = window.setInterval(refreshIncoming, 3_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [apiViewerId, callMode, dataMode, featureFlags.calls]);

  useEffect(() => {
    if (
      callStatus !== "ready" ||
      !callSession ||
      !apiViewerId ||
      dataMode !== "api"
    ) {
      return;
    }
    const remoteParticipant = callParticipants.find(
      (participant) => participant.userId !== apiViewerId,
    );
    if (
      callSession.createdBy !== apiViewerId ||
      remoteParticipant?.state !== "joined" ||
      callOfferSentRef.current
    ) {
      return;
    }
    callOfferSentRef.current = true;
    void (async () => {
      const peer = ensurePeerConnection();
      if (!peer || !remoteParticipant) return;
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await postCallSignal(
        "offer",
        { sdp: offer.sdp ?? "" },
        remoteParticipant.userId,
      );
    })().catch(() => {
      callOfferSentRef.current = false;
      setCallStatus("error");
      setCallError("Не удалось установить соединение. Повторите звонок.");
    });
  }, [
    apiViewerId,
    callParticipants,
    callSession,
    callStatus,
    dataMode,
    ensurePeerConnection,
    postCallSignal,
  ]);

  useEffect(() => {
    if (
      callStatus !== "ready" ||
      !callSession ||
      !apiViewerId ||
      dataMode !== "api"
    ) {
      return;
    }
    let cancelled = false;
    let busy = false;
    const processEvents = async () => {
      if (busy || cancelled) return;
      busy = true;
      try {
        const cursor = callCursorRef.current;
        const response = await fetch(
          `/api/calls/${encodeURIComponent(callSession.id)}/events?limit=50${
            cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
          }`,
          {
            credentials: "same-origin",
            cache: "no-store",
            headers: { accept: "application/json" },
          },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          call?: ApiCall;
          events?: ApiCallEvent[];
          cursor?: string | null;
          error?: {
            message?: string;
            details?: { call?: ApiCall };
          };
        };
        if (!response.ok) {
          const terminalCall = payload.error?.details?.call;
          if (response.status === 410 || response.status === 404 || terminalCall) {
            if (!cancelled) {
              showToast(
                terminalCall?.status === "expired" || response.status === 410
                  ? "Звонок завершён по тайм-ауту"
                  : "Звонок уже завершён",
              );
            }
            endCall(false);
            return;
          }
          throw new Error(
            payload.error?.message ||
              `Call events API returned ${response.status}`,
          );
        }
        if (!Array.isArray(payload.events)) {
          throw new Error("Call events payload is invalid");
        }

        const currentCall = payload.call;
        if (currentCall) {
          if (currentCall.id !== callSession.id) {
            throw new Error("Call events payload references another call");
          }
          const expiresAt = Date.parse(currentCall.expiresAt);
          if (
            currentCall.status === "ended" ||
            currentCall.status === "expired" ||
            (Number.isFinite(expiresAt) && expiresAt <= Date.now())
          ) {
            if (!cancelled) {
              showToast(
                currentCall.status === "expired" || expiresAt <= Date.now()
                  ? "Звонок завершён по тайм-ауту"
                  : "Звонок завершён другим участником",
              );
            }
            endCall(false);
            return;
          }
          const previousCall = callSessionRef.current;
          callSessionRef.current = currentCall;
          if (
            !previousCall ||
            previousCall.status !== currentCall.status ||
            previousCall.joinedAt !== currentCall.joinedAt ||
            previousCall.endedAt !== currentCall.endedAt ||
            previousCall.expiresAt !== currentCall.expiresAt
          ) {
            setCallSession(currentCall);
          }
        }

        if (payload.cursor) {
          callCursorRef.current = payload.cursor;
        }
        let eventFailure = false;
        for (const event of payload.events) {
          try {
            if (!event || typeof event.type !== "string") {
              throw new Error("Malformed call event");
            }
            if (event.type === "participant.joined") {
              const joinedUserId =
                typeof event.payload.userId === "string"
                  ? event.payload.userId
                  : event.fromUserId;
              if (joinedUserId) {
                const participants = callParticipantsRef.current.map(
                  (participant) =>
                    participant.userId === joinedUserId
                      ? {
                          ...participant,
                          state: "joined" as const,
                          joinedAt: event.createdAt,
                        }
                      : participant,
                );
                callParticipantsRef.current = participants;
                setCallParticipants(participants);
              }
              continue;
            }
            if (event.type === "call.ended") {
              showToast("Звонок завершён другим участником");
              endCall(false);
              return;
            }
            if (
              event.fromUserId === apiViewerId ||
              !event.type.startsWith("signal.")
            ) {
              continue;
            }
            const peer = ensurePeerConnection();
            if (!peer || !event.fromUserId) continue;
            if (event.type === "signal.offer") {
              const sdp =
                typeof event.payload.sdp === "string" ? event.payload.sdp : "";
              if (!sdp) continue;
              await peer.setRemoteDescription({ type: "offer", sdp });
              for (const candidate of callPendingIceRef.current.splice(0)) {
                await peer.addIceCandidate(candidate);
              }
              const answer = await peer.createAnswer();
              await peer.setLocalDescription(answer);
              await postCallSignal(
                "answer",
                { sdp: answer.sdp ?? "" },
                event.fromUserId,
              );
            } else if (event.type === "signal.answer") {
              const sdp =
                typeof event.payload.sdp === "string" ? event.payload.sdp : "";
              if (!sdp) continue;
              await peer.setRemoteDescription({ type: "answer", sdp });
              for (const candidate of callPendingIceRef.current.splice(0)) {
                await peer.addIceCandidate(candidate);
              }
            } else if (event.type === "signal.ice") {
              const candidate = event.payload as RTCIceCandidateInit;
              if (peer.remoteDescription) {
                await peer.addIceCandidate(candidate);
              } else {
                callPendingIceRef.current.push(candidate);
              }
            }
          } catch {
            eventFailure = true;
          }
        }
        if (eventFailure && !cancelled) {
          setCallStatus("error");
          setCallError(
            "Получено повреждённое событие звонка. Запустите звонок заново.",
          );
        }
      } catch {
        if (!cancelled) {
          setCallStatus("error");
          setCallError("Служба согласования звонка временно нестабильна.");
        }
      } finally {
        busy = false;
      }
    };
    void processEvents();
    const timer = window.setInterval(processEvents, 800);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    apiViewerId,
    callSession,
    callStatus,
    dataMode,
    endCall,
    ensurePeerConnection,
    postCallSignal,
  ]);

  const confirmRead = useCallback((id: string, createdAt: string) => {
    const reads = readsRef.current;
    if (!reads.confirm(id, createdAt)) return;
    setConversationItems(current => current.map(row =>
      row.id === id && row.latestId && reads.covers(id, row.latestAt)
        ? { ...row, unread: 0 }
        : row,
    ));
    // A newer head may still have an aggregate including the just-read rows.
    const chat = snapshotRef.current.items.find(row => row.id === id);
    if (!reads.covers(id, chat?.latestAt)) stream.current?.update();
  }, []);

  const markVisibleConversationRead = useCallback(
    async (conversationId: string, messageId: string, createdAt: string) => {
      const reads = readsRef.current;
      if (readOnly && reads.covers(conversationId, createdAt)) return;
      if (readOnly && !backendAdapter.markMessageRead) return;

      const failedReceipt = failedReadReceiptsRef.current.get(conversationId);
      if (
        selectedConversationIdRef.current !== conversationId ||
        messageId.startsWith("local-") ||
        confirmedReadReceiptsRef.current.get(conversationId) === messageId ||
        (failedReceipt?.messageId === messageId &&
          failedReceipt.retryAfter > Date.now()) ||
        pendingReadReceiptsRef.current.has(conversationId)
      ) {
        return;
      }

      pendingReadReceiptsRef.current.set(conversationId, messageId);
      try {
        const response = backendAdapter.markMessageRead
          ? await backendAdapter.markMessageRead(conversationId, messageId)
          : await fetch(
              `/api/conversations/${encodeURIComponent(conversationId)}/read`,
              {
                method: "POST",
                credentials: "same-origin",
                headers: {
                  accept: "application/json",
                  "content-type": "application/json",
                },
                body: JSON.stringify({ messageId }),
              },
            );
        if (!response.ok) {
          throw new Error(`Read API returned ${response.status}`);
        }

        if (reads !== readsRef.current) return;
        if (readOnly) {
          failedReadReceiptsRef.current.delete(conversationId);
          confirmRead(conversationId, createdAt);
          return;
        }
        confirmedReadReceiptsRef.current.set(conversationId, messageId);
        failedReadReceiptsRef.current.delete(conversationId);
        setConversationItems((current) =>
          current.map((conversation) =>
            conversation.id === conversationId
              ? { ...conversation, unread: 0 }
              : conversation,
          ),
        );
      } catch {
        if (reads !== readsRef.current) return;
        failedReadReceiptsRef.current.set(conversationId, {
          messageId,
          retryAfter: Date.now() + 7_000,
        });
      } finally {
        if (
          reads === readsRef.current &&
          pendingReadReceiptsRef.current.get(conversationId) === messageId
        ) {
          pendingReadReceiptsRef.current.delete(conversationId);
        }
      }
    },
    [backendAdapter, confirmRead, readOnly],
  );

  const loadConversationMessagePage = useCallback(
    async (
      conversationId: string,
      cursor: string | null = null,
      prepend = false,
      silent = false,
    ) => {
      if (!apiViewerId) return;
      const reads = readsRef.current;
      if (!silent) {
        setLoadingMessageChatIds((current) =>
          current.includes(conversationId)
            ? current
            : [...current, conversationId],
        );
      }
      try {
        const response = await backendAdapter.getMessages(
          conversationId,
          cursor,
          30,
        );
        if (!response.ok) {
          throw new Error(`Messages API returned ${response.status}`);
        }
        const payload = (await response.json()) as {
          messages: ApiMessage[];
          cursor: string | null;
        };
        if (reads !== readsRef.current) return;
        const page = payload.messages.map((message) =>
          mapApiMessage(message, apiViewerId),
        );
        setMessagesByChat((current) => {
          const existing = current[conversationId] ?? [];
          if(backendAdapter.kind==="nestjs")return {...current,[conversationId]:prepend?mergeHistory(page,existing):mergeHistory(existing,page)};
          const combined = prepend
            ? [...page, ...existing]
            : silent
              ? [...existing, ...page]
              : page;
          const deduplicated = Array.from(
            new Map(combined.map((message) => [message.id, message])).values(),
          );
          return { ...current, [conversationId]: deduplicated };
        });
        if (!silent) {
          setMessageCursorsByChat((current) => ({
            ...current,
            [conversationId]: payload.cursor,
          }));
        }
        setLoadedMessageChatIds((current) =>
          current.includes(conversationId)
            ? current
            : [...current, conversationId],
        );
        if (!prepend && cursor === null && (backendAdapter.kind==='edge'||(!stream.current&&!document.hidden&&messageViewportRef.current?.getClientRects().length))) {
          const latestServerMessage = payload.messages.at(-1);
          if (latestServerMessage) {
            void markVisibleConversationRead(
              conversationId,
              latestServerMessage.id,
              latestServerMessage.createdAt,
            );
          }
        }
      } catch {
        if (!silent && reads === readsRef.current) setToast("Не удалось загрузить историю переписки");
      } finally {
        if (!silent && reads === readsRef.current) {
          setLoadingMessageChatIds((current) =>
            current.filter((id) => id !== conversationId),
          );
        }
      }
    },
    [apiViewerId, backendAdapter, markVisibleConversationRead,messageViewportRef],
  );

  const useStream = readOnly && !customer && dataMode === "api" && Boolean(apiViewerId);
  const roomKey=JSON.stringify(conversationItems.filter(c=>c.contour==="internal"&&c.apiKind!=="customer").map(c=>c.id).sort());
  useEffect(()=>{
    if(!useStream||!apiViewerId)return;
    const viewer=apiViewerId;
    const gaps=new Map<string,{cursor:string;head:string}>();
    const rooms=()=>{
      const {items,selected}=snapshotRef.current;
      return items.filter(c=>c.contour==="internal"&&c.apiKind!=="customer"&&c.memberRole!=="guest")
        .sort((a,b)=>Number(b.id===selected)-Number(a.id===selected)).map(c=>c.id);
    };
    const rt=startRealtime(backendAdapter,viewer,setPhase,rooms,async(signal,changed,full)=>{
      const {items,selected}=snapshotRef.current;
      const reads = readsRef.current;
      const started = reads.version;
      const chats=new Map<string,Conversation>();
      let cursor:string|null="";
      for(let page=0;page<20;page++){
        const res=await backendAdapter.getConversationPage!(cursor??"",50,signal);
        if(!res.ok)throw res;
        const data=await res.json() as {conversations:ApiConversation[];cursor:string|null};
        for(const row of data.conversations) chats.set(row.id,mapApiConversation(row,viewer));
        cursor=data.cursor;
        if(!cursor||chats.size>=Math.max(50,items.length)&&items.every(c=>chats.has(c.id)))break;
      }
      signal.throwIfAborted();
      if (reads !== readsRef.current) return false;
      for (const [id, row] of chats) {
        const projected = reads.project(row, started);
        if (!projected) {
          stream.current?.update();
          return false;
        }
        chats.set(id, projected);
      }
      if(cursor&&items.some(c=>!chats.has(c.id)))throw Error("Conversation gap");
      if(snapshotRef.current.items!==items && snapshotRef.current.items.some(x=>!items.some(y=>y.id===x.id)))return false;
      const removed=items.filter(c=>!chats.has(c.id)).map(c=>c.id);
      if(removed.length){
        for(const id of removed){anchors.current.delete(id);gaps.delete(id)}
        setMessagesByChat(old=>{const next={...old};for(const id of removed)delete next[id];return next});
        setLoadedMessageChatIds(old=>old.filter(id=>!removed.includes(id)));
        if(removed.includes(selectedConversationIdRef.current)){setSelectedId("");setMobileView("list")}
      }
      const previous=new Map(items.map(c=>[c.id,c]));
      setConversationItems(Array.from(chats.values(),c=>({...c,muted:previous.get(c.id)?.muted})));
      setConversationCursor(cursor);
      let budget=60;
      for(const row of [...chats.values()].sort((a,b)=>Number(b.id===selected)-Number(a.id===selected))){
        const id=row.id;
        const anchor=anchors.current.get(id);
        if(!anchors.current.has(id)){anchors.current.set(id,row.latestId??null)}
        const gap=gaps.get(id);
        if(!gap&&!changed.has(id)&&(!full||id!==selected)&&(anchor===undefined||anchor===row.latestId))continue;
        if(!row.latestId)continue;
        const result=await recover<ApiMessage>(async before=>{
          if(--budget<0)throw Error("Sync budget exhausted");
          const response=await backendAdapter.getMessages(id,before,30,signal);
          if(!response.ok)throw response;
          return response.json();
        },anchor===undefined?row.latestId:anchor??undefined,gap?.cursor);
        signal.throwIfAborted();
        if (reads !== readsRef.current) return false;
        const latest=result.messages.at(-1);
        if(!latest)continue;

        const page=result.messages.map(m=>mapApiMessage(m,viewer));
        setMessagesByChat(old=>({...old,[id]:mergeHistory(old[id]??[],page)}));
        const head=gap?.head??latest.id;
        if(!result.complete&&result.cursor){
          gaps.set(id,{cursor:result.cursor,head});
          return false;
        }
        gaps.delete(id);
        anchors.current.set(id,head);
        if(gap){stream.current?.update();continue}
        const node=messageViewportRef.current;
        if(id===selected&&id===selectedConversationIdRef.current&&!document.hidden&&node?.getClientRects().length&&isFollowingMessages(node.scrollTop,node.scrollHeight,node.clientHeight))void markVisibleConversationRead(id,latest.id,latest.createdAt);
      }
      return true;
    }, (id, messageId) => {
      const {items, messages} = snapshotRef.current;
      const target = messages[id]?.find(m => m.id === messageId)?.createdAt ??
        items.find(c => c.id === id && c.latestId === messageId)?.latestAt;
      if (target) confirmRead(id, target);
      else readsRef.current.invalidate(id); // notify already schedules an authoritative list
    });
    stream.current=rt;
    return ()=>{rt.dispose();stream.current=null};
  },[apiViewerId,backendAdapter,confirmRead,markVisibleConversationRead,useStream,messageViewportRef]);
  useEffect(()=>{stream.current?.update()},[roomKey,selectedId]);

  const loadMoreConversations = useCallback(async () => {
    const getConversationPage = backendAdapter.getConversationPage;
    if (
      !getConversationPage ||
      !conversationCursor ||
      !apiViewerId ||
      loadingMoreConversations
    ) {
      return;
    }
    const reads = readsRef.current;
    const started = reads.version;
    setLoadingMoreConversations(true);
    try {
      const response = await getConversationPage(conversationCursor, 50);
      const payload = (await response.json().catch(() => ({}))) as {
        conversations?: ApiConversation[];
        cursor?: string | null;
      };
      if (
        !response.ok ||
        !Array.isArray(payload.conversations) ||
        (payload.cursor !== null && typeof payload.cursor !== "string")
      ) {
        throw new Error("Conversation page returned an invalid response");
      }
      if (reads !== readsRef.current) return;
      const page: Conversation[] = [];
      for (const conversation of payload.conversations) {
        const row = reads.project(mapApiConversation(conversation, apiViewerId), started);
        if (!row) {
          stream.current?.update();
          return;
        }
        page.push(row);
      }
      setConversationItems((current) => {
        const byId = new Map(current.map((conversation) => [conversation.id, conversation]));
        for (const conversation of page) {
          if (!byId.has(conversation.id)) byId.set(conversation.id, conversation);
        }
        return [...byId.values()];
      });
      setMessagesByChat((current) => {
        const next = { ...current };
        for (const conversation of page) {
          if (!next[conversation.id]) next[conversation.id] = [];
        }
        return next;
      });
      setConversationCursor(payload.cursor);
    } catch {
      if (reads === readsRef.current) setToast("Не удалось загрузить ещё чаты");
    } finally {
      if (reads === readsRef.current) setLoadingMoreConversations(false);
    }
  }, [apiViewerId, backendAdapter, conversationCursor, loadingMoreConversations]);

  useEffect(() => {
    if (
      dataMode !== "api" ||
      selected.source !== "api" ||
      selected.id === emptyWorkspaceConversation.id ||
      loadedMessageChatIds.includes(selected.id) ||
      loadingMessageChatIds.includes(selected.id)
    ) {
      return;
    }
    const loadTimer = window.setTimeout(() => {
      void loadConversationMessagePage(selected.id);
    }, 0);
    return () => window.clearTimeout(loadTimer);
  }, [
    dataMode,
    loadedMessageChatIds,
    loadConversationMessagePage,
    loadingMessageChatIds,
    selected.id,
    selected.source,
  ]);

  useEffect(() => {
    if (
      dataMode !== "api" ||
      !apiViewerId ||
      selected.source !== "api" ||
      selected.id === emptyWorkspaceConversation.id
    ) {
      return;
    }

    if(useStream)return;
    let cancelled = false;
    let busy = false;
    const refreshLatestMessages = async () => {
      if (
        cancelled ||
        busy ||
        document.visibilityState === "hidden" ||
        !navigator.onLine
      ) {
        return;
      }
      busy = true;
      try {
        await loadConversationMessagePage(selected.id, null, false, true);
      } finally {
        busy = false;
      }
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") {
        void refreshLatestMessages();
      }
    };

    const timer = window.setInterval(refreshLatestMessages, 1_500);
    window.addEventListener("focus", refreshWhenVisible);
    window.addEventListener("online", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshWhenVisible);
      window.removeEventListener("online", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [
    apiViewerId,
    dataMode,
    loadConversationMessagePage,
    selected.id,
    selected.source,
    useStream,
  ]);

  const updateLocalMessage = (
    conversationId: string,
    localId: string,
    update: (message: Message) => Message,
  ) => {
    setMessagesByChat((current) => ({
      ...current,
      [conversationId]: readOnly ? mergeHistory((current[conversationId]??[]).map(message=>message.id===localId?update(message):message),[]) : (current[conversationId] ?? []).map((message) =>
        message.id === localId ? update(message) : message,
      ),
    }));
  };

  const toggleReaction = (
    conversationId: string,
    messageId: string,
    emoji: string,
  ) => {
    if (readOnly && !backendAdapter.toggleReaction) return;
    const reactionKey = `${conversationId}:${messageId}:${emoji}`;
    if (pendingReactionKeysRef.current.has(reactionKey)) return;
    pendingReactionKeysRef.current.add(reactionKey);
    const previousReaction = messagesByChat[conversationId]
      ?.find((message) => message.id === messageId)
      ?.reactions?.find((reaction) => reaction.emoji === emoji);
    const updateReactions = (
      current: Message["reactions"] = [],
    ): NonNullable<Message["reactions"]> => {
      const existing = current.find((reaction) => reaction.emoji === emoji);
      if (!existing) return [...current, { emoji, count: 1, mine: true }];
      if (existing.mine) {
        return existing.count <= 1
          ? current.filter((reaction) => reaction.emoji !== emoji)
          : current.map((reaction) =>
              reaction.emoji === emoji
                ? { ...reaction, count: reaction.count - 1, mine: false }
                : reaction,
            );
      }
      return current.map((reaction) =>
        reaction.emoji === emoji
          ? { ...reaction, count: reaction.count + 1, mine: true }
          : reaction,
      );
    };

    updateLocalMessage(conversationId, messageId, (message) => ({
      ...message,
      reactions: updateReactions(message.reactions),
    }));
    setReactionPickerFor(null);

    const conversation = conversationItems.find(
      (item) => item.id === conversationId,
    );
    if (dataMode !== "api" || conversation?.source !== "api") {
      pendingReactionKeysRef.current.delete(reactionKey);
      showToast(`Реакция ${emoji} сохранена в демо`);
      return;
    }

    const clientNonce = crypto.randomUUID();
    const request = backendAdapter.toggleReaction
      ? backendAdapter.toggleReaction(conversationId, messageId, { emoji, clientNonce })
      : fetch(
          `/api/conversations/${encodeURIComponent(
            conversationId,
          )}/messages/${encodeURIComponent(messageId)}/reactions`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
            },
            body: JSON.stringify({ emoji, clientNonce }),
          },
        );
    void request
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Reaction API returned ${response.status}`);
        }
        const payload = (await response.json()) as {
          reactions?: Message["reactions"];
        };
        if (payload.reactions) {
          updateLocalMessage(conversationId, messageId, (message) => ({
            ...message,
            reactions: payload.reactions,
          }));
        }
        showToast(`Реакция ${emoji} добавлена`);
      })
      .catch(() => {
        updateLocalMessage(conversationId, messageId, (message) => {
          const withoutFailedReaction = (message.reactions ?? []).filter(
            (reaction) => reaction.emoji !== emoji,
          );
          return {
            ...message,
            reactions: previousReaction
              ? [...withoutFailedReaction, previousReaction]
              : withoutFailedReaction,
          };
        });
        showToast("Не удалось сохранить реакцию");
      })
      .finally(() => {
        pendingReactionKeysRef.current.delete(reactionKey);
      });
  };

  const resetConversationDialog = () => {
    setClientChat(false);
    setNewChatTitle("");
    setNewChatUserQuery("");
    setUserSearchResults([]);
    setSelectedNewChatUsers([]);
    setInviteEmail("");
    setInviteEmails([]);
    setNewChatSearchError(null);
  };

  const closeConversationDialog = () => {
    setNewChatOpen(false);
    setMemberTargetConversationId(null);
    resetConversationDialog();
  };

  const openNewConversationDialog = () => {
    if (customer) return;
    if (readOnly && !backendAdapter.createChat) return;
    resetConversationDialog();
    setMemberTargetConversationId(null);
    setNewChatOpen(true);
  };

  const openDirectory = () => {
    if (customer) return;
    if (readOnly && !backendAdapter.getContacts) return;
    setDirectoryQuery("");
    setDirectoryError("");
    setContactProfileUser(null);
    setCallHistoryOpen(false);
    setDirectoryOpen(true);
    setDetailsOpen(false);
  };

  const openContactProfile = (user: ApiUser) => {
    setDirectoryError("");
    setContactProfileUser(user);
    setDirectoryOpen(false);
  };

  const closeContactProfile = useCallback(() => {
    setContactProfileUser(null);
    setDirectoryError("");
    setDirectoryOpen(true);
  }, []);

  const openDirectConversation = async (user: ApiUser) => {
    if (directoryActionUserId) return;
    const existing = conversationItems.find(
      (conversation) =>
        conversation.kind === "direct" &&
        conversation.members?.some((member) => member.id === user.id),
    );
    if (existing) {
      setCallHistoryOpen(false);
      setSelectedId(existing.id);
      setMobileView("chat");
      setDirectoryOpen(false);
      setContactProfileUser(null);
      return;
    }

    setDirectoryActionUserId(user.id);
    try {
      if (dataMode === "api") {
        const response = backendAdapter.createChat
          ? await backendAdapter.createChat(user.displayName, "DIRECT", [user.id], crypto.randomUUID())
          : await fetch("/api/conversations", {
              method: "POST",
              credentials: "same-origin",
              headers: {
                accept: "application/json",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                title: user.displayName,
                kind: "direct",
                roomType: "chat",
                securityLevel: "standard",
                memberIds: [user.id],
                clientNonce: crypto.randomUUID(),
              }),
            });
        const payload = (await response.json().catch(() => ({}))) as {
          conversation?: ApiConversation;
          error?: { message?: string };
        };
        if (!response.ok || !payload.conversation) {
          throw new Error(payload.error?.message || "Не удалось создать диалог");
        }
        const conversation = mapApiConversation(
          payload.conversation,
          apiViewerId ?? "",
        );
        setConversationItems((current) => [
          conversation,
          ...current.filter((item) => item.id !== conversation.id),
        ]);
        setMessagesByChat((current) => ({
          ...current,
          [conversation.id]: current[conversation.id] ?? [],
        }));
        setSelectedId(conversation.id);
      } else {
        const conversationId = `demo-direct-${user.id}`;
        const conversation: Conversation = {
          id: conversationId,
          title: user.displayName,
          initials: initialsFor(user.displayName),
          color: colorFor(user.id),
          preview: "Начните личный диалог",
          time: "",
          unread: 0,
          contour: "internal",
          kind: "direct",
          roomType: "chat",
          source: "demo",
          canPost: true,
          securityLevel: "standard",
          members: [
            {
              ...user,
              conversationRole: "member",
              canPost: true,
            },
          ],
        };
        setConversationItems((current) => [conversation, ...current]);
        setMessagesByChat((current) => ({ ...current, [conversationId]: [] }));
        setSelectedId(conversationId);
      }
      setCallHistoryOpen(false);
      setMobileView("chat");
      setDirectoryOpen(false);
      setContactProfileUser(null);
      showToast(`Диалог с ${user.displayName} открыт`);
    } catch (error) {
      setDirectoryError(
        error instanceof Error ? error.message : "Не удалось открыть диалог",
      );
    } finally {
      setDirectoryActionUserId(null);
    }
  };

  const toggleContact = async (user: ApiUser) => {
    if (directoryActionUserId) return;
    const isContact = contactIds.includes(user.id);
    setDirectoryError("");
    setDirectoryActionUserId(user.id);
    try {
      if (dataMode === "api") {
        const response = backendAdapter.setContact
          ? await backendAdapter.setContact(user.id, !isContact)
          : await fetch(
              isContact
                ? `/api/contacts?userId=${encodeURIComponent(user.id)}`
                : "/api/contacts",
              {
                method: isContact ? "DELETE" : "POST",
                credentials: "same-origin",
                headers: {
                  accept: "application/json",
                  ...(isContact ? {} : { "content-type": "application/json" }),
                },
                ...(isContact ? {} : { body: JSON.stringify({ userId: user.id }) }),
              },
            );
        const payload = (await response.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        if (!response.ok) {
          throw new Error(payload.error?.message || "Не удалось изменить контакт");
        }
      }
      setContactIds((current) =>
        isContact
          ? current.filter((id) => id !== user.id)
          : [...new Set([...current, user.id])],
      );
      setDirectoryUsers((current) =>
        directoryQuery.trim()
          ? current.map((item) =>
              item.id === user.id ? { ...item, isContact: !isContact } : item,
            )
          : isContact
            ? current.filter((item) => item.id !== user.id)
            : current.map((item) =>
                item.id === user.id ? { ...item, isContact: true } : item,
              ),
      );
      showToast(isContact ? "Контакт удалён" : "Контакт добавлен");
    } catch (error) {
      setDirectoryError(
        error instanceof Error ? error.message : "Не удалось изменить контакт",
      );
    } finally {
      setDirectoryActionUserId(null);
    }
  };

  const openConversationResources = async (panel: "files" | "links") => {
    if (mediaUnavailable) return;
    setResourcePanel(panel);
    setResourceLoading(true);
    setResourceError("");
    setConversationMedia([]);
    setConversationLinks([]);
    try {
      if (dataMode === "api" && selected.source === "api") {
        const response = await (backendAdapter.mediaRequest ?? fetch)(
          `/api/conversations/${encodeURIComponent(selected.id)}/media`,
          {
            credentials: "same-origin",
            cache: "no-store",
            headers: { accept: "application/json" },
          },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          media?: ConversationMediaResource[];
          links?: ConversationLinkResource[];
          error?: { message?: string };
        };
        if (!response.ok) {
          throw new Error(payload.error?.message || "Материалы недоступны");
        }
        setConversationMedia(payload.media ?? []);
        setConversationLinks(payload.links ?? []);
      } else {
        const demoMedia: ConversationMediaResource[] = messages.flatMap(
          (message) => {
            const source = message.attachment?.url
              ? {
                  id: message.attachment.id ?? `demo-file-${message.id}`,
                  url: message.attachment.url,
                  fileName: message.attachment.name,
                  mimeType:
                    message.attachment.mimeType ?? "application/octet-stream",
                  size: message.attachment.size ?? 0,
                  purpose: "attachment" as const,
                  durationMs: null,
                }
              : message.media
                ? {
                    id: message.media.id ?? `demo-media-${message.id}`,
                    url: message.media.url,
                    fileName:
                      message.media.kind === "video"
                        ? "Видеосообщение"
                        : "Голосовое сообщение",
                    mimeType: message.media.mimeType ?? "",
                    size: 0,
                    purpose:
                      message.media.kind === "video"
                        ? ("video-message" as const)
                        : ("voice" as const),
                    durationMs: message.media.durationMs ?? null,
                  }
                : null;
            return source
              ? [
                  {
                    ...source,
                    conversationId: selected.id,
                    createdAt: new Date().toISOString(),
                    messageId: message.id,
                    messageBody: message.text,
                    senderName: message.author,
                    messageCreatedAt: new Date().toISOString(),
                  },
                ]
              : [];
          },
        );
        const demoLinks: ConversationLinkResource[] = [];
        const seen = new Set<string>();
        for (const message of messages) {
          for (const match of message.text.matchAll(/https?:\/\/[^\s<>"']+/giu)) {
            try {
              const parsed = new URL(match[0].replace(/[),.;!?\]}]+$/u, ""));
              if (seen.has(parsed.href)) continue;
              seen.add(parsed.href);
              demoLinks.push({
                messageId: message.id,
                url: parsed.href,
                host: parsed.hostname,
                messageBody: message.text,
                senderName: message.author,
                createdAt: new Date().toISOString(),
              });
            } catch {
              // Ignore malformed demo links.
            }
          }
        }
        setConversationMedia(demoMedia);
        setConversationLinks(demoLinks);
      }
    } catch (error) {
      setResourceError(
        error instanceof Error ? error.message : "Не удалось загрузить материалы",
      );
    } finally {
      setResourceLoading(false);
    }
  };

  const openMemberDialog = () => {
    if (selected.kind === "direct") {
      showToast("Личный диалог нельзя превратить в группу — создайте новый чат");
      return;
    }
    resetConversationDialog();
    setMemberTargetConversationId(selected.id);
    setNewChatOpen(true);
  };

  const createConversation = async (event: FormEvent) => {
    event.preventDefault();
    if (customer || (inviteEmails.length && !canInvite)) return;
    if (memberTargetConversationId) {
      if (
        creatingChat ||
        (selectedNewChatUsers.length === 0 && inviteEmails.length === 0)
      ) {
        return;
      }
      setCreatingChat(true);
      try {
        if (dataMode === "api") {
          let latestConversation: ApiConversation | null = null;
          let failedMembers = 0;
          for (const user of selectedNewChatUsers) {
            try {
              const response = backendAdapter.addMember
                ? await backendAdapter.addMember(memberTargetConversationId, user.id)
                : await fetch(
                    `/api/conversations/${encodeURIComponent(
                      memberTargetConversationId,
                    )}/members`,
                    {
                      method: "POST",
                      credentials: "same-origin",
                      headers: {
                        accept: "application/json",
                        "content-type": "application/json",
                      },
                      body: JSON.stringify({ userId: user.id }),
                    },
                  );
              if (!response.ok) {
                throw new Error(`Members API returned ${response.status}`);
              }
              const payload = (await response.json()) as {
                conversation: ApiConversation;
              };
              latestConversation = payload.conversation;
            } catch {
              failedMembers += 1;
            }
          }

          if (latestConversation) {
            const refreshed = mapApiConversation(
              latestConversation,
              apiViewerId ?? "",
            );
            setConversationItems((current) =>
              current.map((conversation) =>
                conversation.id === refreshed.id ? refreshed : conversation,
              ),
            );
          }

          const inviteResults = await Promise.allSettled(
            inviteEmails.map(async (email) => {
              const response = backendAdapter.issueInvitation
                ? await backendAdapter.issueInvitation(email, memberTargetConversationId)
                : await fetch("/api/invitations", {
                method: "POST",
                credentials: "same-origin",
                headers: {
                  accept: "application/json",
                  "content-type": "application/json",
                },
                body: JSON.stringify({
                  email,
                  conversationId: memberTargetConversationId,
                  memberRole: "member",
                  accountType: "internal",
                  expiresInHours: 72,
                  clientNonce: crypto.randomUUID(),
                }),
              });
              if (!response.ok) {
                throw new Error(`Invitation API returned ${response.status}`);
              }
              const payload = (await response.json()) as {
                invitation?: { inviteUrl?: string; role?: CreatedInvitation["role"] };
                inviteUrl?: string;
              };
              const inviteUrl =
                payload.inviteUrl ?? payload.invitation?.inviteUrl;
              if (!inviteUrl) throw new Error("Invitation URL is missing");
              return { email, inviteUrl, role: payload.invitation?.role } satisfies CreatedInvitation;
            }),
          );
          const invitationLinks = inviteResults.flatMap((result) =>
            result.status === "fulfilled" ? [result.value] : [],
          );
          const failedInvitations = inviteResults.filter(
            (result) => result.status === "rejected",
          ).length;
          const addedCount = selectedNewChatUsers.length - failedMembers;
          if (addedCount === 0 && invitationLinks.length === 0) {
            throw new Error("No participant access was added");
          }
          setCreatedInvitations(invitationLinks);
          showToast(
            failedMembers + failedInvitations > 0
              ? "Часть участников не добавлена — проверьте права и повторите"
              : invitationLinks.length > 0
                ? "Участники добавлены, ссылки приглашений готовы"
                : "Участники добавлены в чат",
          );
        } else {
          setConversationItems((current) =>
            current.map((conversation) =>
              conversation.id === memberTargetConversationId
                ? {
                    ...conversation,
                    members: [
                      ...(conversation.members ?? []),
                      ...selectedNewChatUsers.map((user) => ({
                        ...user,
                        conversationRole: "member" as const,
                        canPost: true,
                      })),
                    ],
                  }
                : conversation,
            ),
          );
          setCreatedInvitations(
            inviteEmails.map((email) => ({
              email,
              inviteUrl: `${window.location.origin}/invite#demo=${encodeURIComponent(
                email,
              )}`,
            })),
          );
          showToast("Участники добавлены в демо-чат");
        }
        closeConversationDialog();
      } catch {
        showToast("Не удалось добавить участников");
      } finally {
        setCreatingChat(false);
      }
      return;
    }
    const participantCount = selectedNewChatUsers.length + inviteEmails.length;
    const createsDirectConversation =
      !clientChat && participantCount === 1 && selectedNewChatUsers.length === 1;
    const fallbackTitle =
      createsDirectConversation
        ? selectedNewChatUsers[0]!.displayName
        : participantCount === 1 && inviteEmails.length === 1
          ? inviteEmails[0]!.split("@")[0]!
          : "";
    const title = newChatTitle.trim() || fallbackTitle;
    if (!title || creatingChat) return;
    setCreatingChat(true);

    try {
      if (dataMode === "api") {
        let conversation: Conversation | null = null;
        {
          const kind = createsDirectConversation ? "direct" : "group";
          const response = backendAdapter.createChat
            ? await backendAdapter.createChat(
                title,
                clientChat ? "CLIENT" : createsDirectConversation ? "DIRECT" : "GROUP",
                selectedNewChatUsers.map((user) => user.id),
                crypto.randomUUID(),
              )
            : await fetch("/api/conversations", {
                method: "POST",
                credentials: "same-origin",
                headers: {
                  accept: "application/json",
                  "content-type": "application/json",
                },
                body: JSON.stringify({
                  title,
                  kind,
                  securityLevel: "standard",
                  roomType: "chat",
                  memberIds: selectedNewChatUsers.map((user) => user.id),
                  clientNonce: crypto.randomUUID(),
                }),
              });
          if (!response.ok) {
            throw new Error(`Conversation API returned ${response.status}`);
          }
          const payload = (await response.json()) as {
            conversation: ApiConversation;
          };
          conversation = mapApiConversation(
            payload.conversation,
            apiViewerId ?? "",
          );
          setConversationItems((current) => [
            conversation!,
            ...current.filter((item) => item.id !== conversation!.id),
          ]);
          setMessagesByChat((current) => ({
            ...current,
            [conversation!.id]: current[conversation!.id] ?? [],
          }));
          setSelectedId(conversation.id);
          if (!createsDirectConversation || !backendAdapter.createChat) {
            setLoadedMessageChatIds((current) =>
              current.includes(conversation!.id)
                ? current
                : [...current, conversation!.id],
            );
          }
          setMessageCursorsByChat((current) => ({
            ...current,
            [conversation!.id]: null,
          }));
          setMobileView("chat");
        }

        const inviteResults = await Promise.allSettled(
          inviteEmails.map(async (email) => {
            const inviteResponse = backendAdapter.issueInvitation
              ? await backendAdapter.issueInvitation(email, conversation?.id)
              : await fetch("/api/invitations", {
                method: "POST",
                credentials: "same-origin",
                headers: {
                  accept: "application/json",
                  "content-type": "application/json",
                },
                body: JSON.stringify({
                  email,
                  ...(conversation ? { conversationId: conversation.id } : {}),
                  memberRole: "member",
                  accountType: "internal",
                  expiresInHours: 72,
                  clientNonce: crypto.randomUUID(),
                }),
              });
            if (!inviteResponse.ok) {
              throw new Error(
                `Invitation API returned ${inviteResponse.status}`,
              );
            }
            const payload = (await inviteResponse.json()) as {
              invitation?: { inviteUrl?: string; role?: CreatedInvitation["role"] };
              inviteUrl?: string;
            };
            const inviteUrl =
              payload.inviteUrl ?? payload.invitation?.inviteUrl;
            if (!inviteUrl) {
              throw new Error("Invitation API did not return a one-time URL");
            }
            return { email, inviteUrl, role: payload.invitation?.role } satisfies CreatedInvitation;
          }),
        );
        const invitationLinks = inviteResults.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        );
        const failedInvitations = inviteResults.filter(
            (result) => result.status === "rejected",
        ).length;
        setCreatedInvitations(invitationLinks);
        showToast(
          failedInvitations > 0
            ? `${failedInvitations} приглаш. не созданы — остальные ссылки готовы`
            : invitationLinks.length > 0
              ? conversation
                ? "Чат создан — передайте одноразовые ссылки приглашённым"
                : "Одноразовые ссылки готовы; чат создайте после входа приглашённых"
              : "Чат создан",
        );
      } else {
        const conversationId = `demo-${crypto.randomUUID()}`;
        const conversation: Conversation = {
          id: conversationId,
          title,
          initials: initialsFor(title),
          color: colorFor(title),
          preview: "Новый личный диалог",
          time: "сейчас",
          unread: 0,
          contour: "internal",
          roomType: "chat",
          kind: selectedNewChatUsers.length === 1 ? "direct" : "group",
          source: "demo",
          verified: false,
          canPost: true,
          securityLevel: "standard",
          members: selectedNewChatUsers.map((user) => ({
            ...user,
            conversationRole: "member",
            canPost: true,
          })),
        };
        setConversationItems((current) => [conversation, ...current]);
        setMessagesByChat((current) => ({
          ...current,
          [conversationId]: [
            {
              id: `system-${conversationId}`,
              author: "DChat",
              initials: "D",
              color: "system",
              text: "Группа создана. Добавляйте участников и начинайте обсуждение.",
              time: "сейчас",
              system: true,
            },
          ],
        }));
        setSelectedId(conversationId);
        setMobileView("chat");
        showToast(
          inviteEmails.length > 0
            ? "Демо-чат создан, ссылки приглашений подготовлены"
            : "Демо-чат создан",
        );
      }

      closeConversationDialog();
    } catch {
      showToast("Не удалось создать чат");
    } finally {
      setCreatingChat(false);
    }
  };

  const toggleSelectedMuted = async () => {
    if (
      selected.id === emptyWorkspaceConversation.id ||
      mutingConversationIds.includes(selected.id)
    ) {
      return;
    }
    const conversationId = selected.id;
    const nextMuted = !selected.muted;
    setConversationItems((current) =>
      current.map((conversation) =>
        conversation.id === conversationId
          ? { ...conversation, muted: nextMuted }
          : conversation,
      ),
    );
    if (dataMode !== "api" || selected.source !== "api") {
      showToast(nextMuted ? "Чат без звука" : "Уведомления включены");
      return;
    }

    setMutingConversationIds((current) => [...current, conversationId]);
    try {
      const response = await backendAdapter.setChatMuted(conversationId, nextMuted);
      if (!response.ok) {
        throw new Error(`Notification preferences returned ${response.status}`);
      }
      showToast(nextMuted ? "Чат без звука" : "Уведомления включены");
    } catch {
      setConversationItems((current) =>
        current.map((conversation) =>
          conversation.id === conversationId
            ? { ...conversation, muted: !nextMuted }
            : conversation,
        ),
      );
      showToast("Не удалось изменить уведомления этого чата");
    } finally {
      setMutingConversationIds((current) =>
        current.filter((id) => id !== conversationId),
      );
    }
  };

  const archiveSelectedConversation = () => {
    setArchivedIds((current) => [...current, selected.id]);
    setSelectedId("");
    setMobileView("list");
    setDetailsOpen(false);
    showToast("Чат перемещён в архив");
  };

  const deleteSelectedConversation = async () => {
    if (!canDeleteSelectedConversation) return;
    if (!window.confirm(`Удалить «${selected.title}» и всю историю безвозвратно?`)) {
      return;
    }
    try {
      if (dataMode === "api" && selected.source === "api") {
        const response = backendAdapter.deleteChat
          ? await backendAdapter.deleteChat(selected.id)
          : await fetch(
              `/api/conversations/${encodeURIComponent(selected.id)}`,
              {
                method: "DELETE",
                credentials: "same-origin",
                headers: { accept: "application/json" },
              },
            );
        const payload = (await response.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        if (!response.ok) {
          throw new Error(payload.error?.message || "Не удалось удалить чат");
        }
      }
      const remaining = conversationItems.filter((item) => item.id !== selected.id);
      setConversationItems(remaining);
      setPinnedConversationIds((current) =>
        current.filter((conversationId) => conversationId !== selected.id),
      );
      setMessagesByChat((current) => {
        const next = { ...current };
        delete next[selected.id];
        return next;
      });
      setSelectedId("");
      setDetailsOpen(false);
      setMobileView("list");
      showToast("Чат удалён");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Не удалось удалить чат");
    }
  };

  const removeSelectedMember = async (member: ApiConversationMember) => {
    if (
      !canManageSelectedConversation ||
      member.id === apiViewerId ||
      member.conversationRole === "owner"
    ) {
      return;
    }
    if (!window.confirm(`Удалить ${member.displayName} из чата?`)) return;
    try {
      if (dataMode === "api" && selected.source === "api") {
        const response = backendAdapter.removeMember
          ? await backendAdapter.removeMember(selected.id, member.id)
          : await fetch(
              `/api/conversations/${encodeURIComponent(selected.id)}/members?userId=${encodeURIComponent(member.id)}`,
              {
                method: "DELETE",
                credentials: "same-origin",
                headers: { accept: "application/json" },
              },
            );
        const payload = (await response.json().catch(() => ({}))) as {
          conversation?: ApiConversation;
          error?: { message?: string };
        };
        if (!response.ok || !payload.conversation) {
          throw new Error(payload.error?.message || "Не удалось удалить участника");
        }
        const refreshed = mapApiConversation(payload.conversation, apiViewerId ?? "");
        setConversationItems((current) =>
          current.map((item) => (item.id === refreshed.id ? refreshed : item)),
        );
      } else {
        setConversationItems((current) =>
          current.map((item) =>
            item.id === selected.id
              ? {
                  ...item,
                  members: item.members?.filter((currentMember) => currentMember.id !== member.id),
                }
              : item,
          ),
        );
      }
      showToast(`${member.displayName} удалён из чата`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Не удалось удалить участника");
    }
  };

  const sendMessage = (event?: FormEvent, overrideText?: string) => {
    event?.preventDefault();
    if (
      readOnly &&
      (!backendAdapter.sendMessage || overrideText !== undefined || (pendingAttachment && mediaUnavailable))
    ) {
      return;
    }
    if (pendingAttachment && overrideText === undefined) {
      void uploadPendingAttachment();
      return;
    }
    const text = (overrideText ?? draft).trim();
    if (!text) return;
    const sticker = parseSticker(text);

    const clientNonce = crypto.randomUUID();
    const localId = `local-${clientNonce}`;
    const conversationId = selected.id;
    const persistsToApi = dataMode === "api" && selected.source === "api";
    const newMessage: Message = {
      id: localId,
      author: displayUserName,
      initials: displayUserName
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0])
        .join("")
        .toLocaleUpperCase("ru"),
      color: "blue",
      text: sticker?.label ?? text,
      sticker,
      time: new Intl.DateTimeFormat("ru", {
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date()),
      own: true,
      status: persistsToApi ? "pending" : "read",
      replyTo: replyingTo
        ? {
            id: replyingTo.id,
            author: replyingTo.author,
            text: replyingTo.text,
          }
        : undefined,
    };

    setMessagesByChat((current) => ({
      ...current,
      [conversationId]: [...(current[conversationId] ?? []), newMessage],
    }));
    setConversationItems((current) => {
      const updated = current.map((conversation) =>
        conversation.id === conversationId
          ? {
              ...conversation,
              preview: sticker ? `Стикер · ${sticker.label}` : text,
              time: newMessage.time,
              unread: 0,
            }
          : conversation,
      );
      const active = updated.find(
        (conversation) => conversation.id === conversationId,
      );
      return active
        ? [
            active,
            ...updated.filter(
              (conversation) => conversation.id !== conversationId,
            ),
          ]
        : updated;
    });
    setDraft("");
    const replyToMessage = replyingTo;
    setReplyingTo(null);

    if (!persistsToApi) {
      showToast(
        sticker
          ? "Стикер добавлен в демонстрационный диалог"
          : "Сообщение добавлено в демонстрационный диалог",
      );
      return;
    }
    if (!online) {
      updateLocalMessage(conversationId, localId, (message) => ({
        ...message,
        status: "failed",
      }));
      showToast("Нет сети — сообщение не было отправлено");
      return;
    }

    const replyToId =
      replyToMessage && !replyToMessage.id.startsWith("local-")
        ? replyToMessage.id
        : undefined;
    const request = backendAdapter.sendMessage
      ? backendAdapter.sendMessage(conversationId, { text, clientNonce, replyToId })
      : fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({ text, clientNonce, replyToId }),
        });
    void request.then(async (response) => {
        if (!response.ok) {
          throw new Error(`Message API returned ${response.status}`);
        }
        const payload = (await response.json()) as {
          message: ApiMessage;
          outboxEventId: string | null;
        };
        updateLocalMessage(conversationId, localId, () => ({
          ...mapApiMessage(payload.message, payload.message.sender.id),
          own: true,
        }));
        showToast(
          payload.outboxEventId
            ? "Сообщение сохранено и поставлено в CRM outbox"
            : "Сообщение отправлено",
        );
      })
      .catch(() => {
        updateLocalMessage(conversationId, localId, (message) => ({
          ...message,
          status: "failed",
        }));
        showToast("Не удалось отправить — повторите после проверки соединения");
      });
  };

  const sendSticker = (sticker: DChatSticker) => {
    if (selected.canPost === false) {
      showToast("Отправка сообщений в этом чате отключена");
      return;
    }
    setRecentStickerIds((current) => [
      sticker.id,
      ...current.filter((id) => id !== sticker.id),
    ].slice(0, 12));
    setStickerCategory("recent");
    setComposerPickerOpen(false);
    setPickerQuery("");
    sendMessage(undefined, serializeSticker(sticker));
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const enterToSend = viewerProfile?.settings.enterToSend ?? true;
    const shouldSend = enterToSend
      ? event.key === "Enter" && !event.shiftKey
      : event.key === "Enter" && (event.ctrlKey || event.metaKey);
    if (shouldSend) {
      event.preventDefault();
      sendMessage();
    }
  };

  return (
    <MediaContext.Provider value={backendAdapter.mediaRequest}>
      {scanState && <div className="toast" role="status" data-scan={scanState} style={{zIndex: 10000, pointerEvents: "none", top: 8, bottom: "auto"}}>
        {scanState === "PENDING" ? "Проверяем файл…" :
          scanState === "CLEAN" ? "Проверка пройдена" :
          scanState === "RESELECT" ? "Проверка пройдена. Для отправки выберите файл заново." :
          scanState === "INFECTED" ? "Файл отклонён. Выберите другой." : "Не удалось проверить файл. Повторите загрузку."}
      </div>}
    <main className="dchat-viewport">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />

      <section
        className={`messenger-shell view-${mobileView} ${
          detailsOpen ? "details-open" : ""
        } ${leftPanelOpen ? "" : "sidebar-closed"} ${
          detailsOpen ? "" : "context-closed"
        } ${callHistoryOpen ? "call-history-open" : ""} density-${
          viewerProfile?.settings.chatDensity ?? "comfortable"
        } wallpaper-${
          viewerProfile?.settings.chatWallpaper ?? "midnight"
        } accent-${viewerProfile?.accentColor ?? "sapphire"} ${
          viewerProfile?.settings.motionEnabled === false ? "motion-disabled" : ""
        }`}
        aria-label="Мессенджер DChat"
      >
        <aside className="sidebar" id="conversation-panel">
          <header className="brand-row">
            <div className="brand-lockup">
              <span className="brand-mark" aria-hidden="true">
                D
              </span>
              <span>
                <strong>DChat</strong>
                {useStream?<small role="status" data-realtime={phase}>{labels[phase]}</small>:<small>на связи</small>}
              </span>
            </div>
            {!customer && <div className={contactDirectoryStyles.brandActions}>
              <IconButton
                label="Новый чат"
                onClick={openNewConversationDialog}
                disabled={(readOnly && !backendAdapter.createChat) || workspaceLoading || Boolean(workspaceError)}
              >
                <CirclePlus size={19} />
              </IconButton>
            </div>}
          </header>

          <nav className="section-nav" aria-label="Разделы DChat">
            <button type="button" className={!callHistoryOpen && !directoryOpen && !settingsOpen ? "active" : ""} onClick={() => { setCallHistoryOpen(false); setDirectoryOpen(false); setMobileView("list"); }}>
              <MessageCircleMore size={20} /><span>Чаты</span>
            </button>
            {!customer && <button type="button" disabled={readOnly && !backendAdapter.getContacts} className={directoryOpen ? "active" : ""} onClick={openDirectory}>
              <Users size={20} /><span>Контакты</span>
            </button>}
            <button type="button" disabled={readOnly} title="История звонков" className={callHistoryOpen ? "active" : ""} onClick={() => { setCallHistoryOpen(true); setDirectoryOpen(false); setDetailsOpen(false); setMobileView("chat"); }}>
              <Phone size={20} /><span>Звонки</span>
            </button>
            <button type="button" className={settingsOpen ? "active" : ""} onClick={() => setSettingsOpen(true)}>
              <CircleUserRound size={20} /><span>Профиль</span>
            </button>
          </nav>

          <PinnedChatsBar
            conversations={pinEligibleConversations}
            pinnedConversationIds={pinnedConversationIds}
            selectedConversationId={
              callHistoryOpen ? undefined : selected.id
            }
            disabled={
              (readOnly && !backendAdapter.replacePinnedConversations) ||
              workspaceLoading ||
              Boolean(workspaceError) ||
              pinnedConversationsSaving
            }
            onOpenConversation={chooseConversation}
            onUpdatePinnedConversationIds={updatePinnedConversationIds}
          />

          <div className="sidebar-search">
            <Search size={17} aria-hidden="true" />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Поиск по чатам"
              aria-label="Поиск по чатам"
              disabled={workspaceLoading || Boolean(workspaceError)}
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Очистить поиск"
              >
                <X size={15} />
              </button>
            ) : (
              <kbd>⌘K</kbd>
            )}
          </div>

          <nav className="chat-filters" aria-label="Фильтры чатов">
            {(
              [
                ["all", "Все"],
                ["unread", "Новые"],
                ["groups", "Группы"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={filter === value ? "active" : ""}
                onClick={() => setFilter(value)}
                disabled={workspaceLoading || Boolean(workspaceError)}
              >
                {label}
                {value === "unread" && unreadTotal > 0 && (
                  <span>{unreadTotal}</span>
                )}
              </button>
            ))}
          </nav>

          <div className="conversation-list">
            {workspaceLoading ? (
              <div className="empty-search" role="status">
                <Clock3 size={24} />
                <strong>Загружаем чаты…</strong>
                <span>Синхронизируем ваши разговоры</span>
              </div>
            ) : workspaceError ? (
              <div className="empty-search workspace-list-error" role="alert">
                <Wifi size={24} />
                <strong>{workspaceError.title}</strong>
                <span>{workspaceError.message}</span>
                <div className="workspace-state-actions">
                  <button
                    type="button"
                    onClick={() =>
                      setWorkspaceLoadAttempt((attempt) => attempt + 1)
                    }
                  >
                    Повторить
                  </button>
                  {(workspaceError.kind === "signed-out" ||
                    workspaceError.kind === "access") &&
                    onRequestSignOut && (
                      <button type="button" onClick={onRequestSignOut}>
                        Сменить аккаунт
                      </button>
                    )}
                </div>
              </div>
            ) : visibleConversations.length > 0 ? (
              visibleConversations.map((conversation) => (
                <button
                  type="button"
                  key={conversation.id}
                  className={`conversation-row ${
                    selected.id === conversation.id ? "selected" : ""
                  }`}
                  onClick={() => chooseConversation(conversation.id)}
                >
                  <Avatar
                    initials={conversation.initials}
                    color={conversation.color}
                    online={conversation.online}
                    src={conversation.avatarUrl}
                    presenceState={conversation.presenceState}
                    statusEmoji={conversation.statusEmoji}
                    accentColor={conversation.accentColor}
                    badge={conversation.profileBadge}
                  />
                  <span className="conversation-content">
                    <span className="conversation-heading">
                      <strong>{conversation.title}</strong>
                      <time>{conversation.time}</time>
                    </span>
                    <span className="conversation-preview">
                      <span>
                        {viewerProfile?.settings.showMessagePreview === false
                          ? conversation.statusEmoji
                            ? `${conversation.statusEmoji} Персональный статус`
                            : "Новое сообщение"
                          : conversation.preview}
                      </span>
                      {conversation.muted && <Bell size={13} />}
                      {conversation.unread > 0 && (
                        <b>{conversation.unread}</b>
                      )}
                    </span>
                  </span>
                </button>
              ))
            ) : conversationItems.length === 0 ? (
              <div className="empty-search">
                <MessageCircleMore size={24} />
                <strong>Пока нет чатов</strong>
                <span>Создайте личный диалог или группу</span>
              </div>
            ) : (
              <div className="empty-search">
                <Search size={24} />
                <strong>Ничего не найдено</strong>
                <span>Проверьте запрос или смените фильтр</span>
              </div>
            )}
            {!workspaceLoading && !workspaceError && conversationCursor && (
              <button
                type="button"
                className="conversation-load-more"
                onClick={() => void loadMoreConversations()}
                disabled={loadingMoreConversations}
              >
                {loadingMoreConversations ? "Загружаем…" : "Показать ещё"}
              </button>
            )}
          </div>

          <footer className="sync-status">
            <span
              className={`${online ? "is-online" : "is-offline"} ${
                workspaceLoading ? "is-syncing" : ""
              }`}
              aria-label={
                workspaceLoading
                  ? "Синхронизация изменений"
                  : online
                    ? "Изменения сохранены"
                    : "Автономный режим"
              }
              title={
                workspaceLoading
                  ? "Синхронизация изменений"
                  : online
                    ? "Изменения сохранены"
                    : "Автономный режим"
              }
            >
              <Wifi size={14} />
            </span>
            <div className="profile-menu-anchor" ref={profileMenuRef}>
              {profileMenuOpen && (
                <section
                  id="profile-menu"
                  className="profile-popover"
                  role="dialog"
                  aria-label="Профиль пользователя"
                >
                  <header>
                    <Avatar
                      initials={initialsFor(displayUserName)}
                      color="blue"
                      size="medium"
                      online={online}
                      src={readOnly ? previewAvatar : viewerProfile?.avatarUrl}
                      presenceState={viewerProfile?.presenceState}
                      statusEmoji={viewerProfile?.statusEmoji}
                      accentColor={viewerProfile?.accentColor}
                      badge={viewerProfile?.profileBadge}
                    />
                    <span>
                      <strong>{displayUserName}</strong>
                      <small>
                        {viewerProfile?.statusText ||
                          viewerProfile?.jobTitle ||
                          displayUserEmail}
                      </small>
                    </span>
                  </header>
                  <button
                    type="button"
                    className="profile-settings"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      setSettingsOpen(true);
                    }}
                  >
                    <SlidersHorizontal size={16} />
                    Профиль и настройки
                    <ChevronRight size={15} />
                  </button>
                   <div className="profile-auth-method">
                    <ShieldCheck size={15} />
                    <span>
                      <small>Способ входа</small>
                      <strong>{authMethodLabel}</strong>
                     </span>
                   </div>
                  {viewerIsAdmin && (!readOnly || backendAdapter.admin) && (
                    <a
                      className="profile-admin"
                      href="/admin"
                      onClick={() => setProfileMenuOpen(false)}
                    >
                      <Settings2 size={16} />
                      Админ-панель
                      <ChevronRight size={15} />
                    </a>
                  )}
                   <button
                    type="button"
                    className="profile-signout"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      if (onRequestSignOut) {
                        onRequestSignOut();
                      } else {
                        showToast("Выход выполняется через аккаунт Sites");
                      }
                    }}
                  >
                    <ArrowLeft size={16} />
                    Выйти
                  </button>
                </section>
              )}
              <button
                type="button"
                aria-label={
                  profileMenuOpen ? "Закрыть меню профиля" : "Открыть меню профиля"
                }
                aria-controls="profile-menu"
                aria-expanded={profileMenuOpen}
                aria-haspopup="dialog"
                onClick={() => setProfileMenuOpen((value) => !value)}
              >
                <Avatar
                  initials={initialsFor(displayUserName)}
                  color="blue"
                  size="small"
                  online={online}
                  src={readOnly ? previewAvatar : viewerProfile?.avatarUrl}
                  presenceState={viewerProfile?.presenceState}
                  statusEmoji={viewerProfile?.statusEmoji}
                  accentColor={viewerProfile?.accentColor}
                />
              </button>
            </div>
          </footer>
        </aside>

        <section className="chat-stage">
          {callHistoryOpen ? (
            <div className="call-history-stage">
              <CallHistoryPanel
                active
                callDisabled={Boolean(callMode) || featureFlags.calls === false}
                onCall={(conversationId, mode) => {
                  const target = conversationItems.find((item) => item.id === conversationId);
                  if (target) void beginCall(mode, target);
                  else showToast("Чат больше недоступен");
                }}
                onBack={() => {
                  setCallHistoryOpen(false);
                  setMobileView("list");
                }}
                onOpenConversation={(conversationId) => {
                  setCallHistoryOpen(false);
                  chooseConversation(conversationId);
                }}
              />
            </div>
          ) : hasSelectedConversation ? (
            <>
          <header className="chat-header">
            <IconButton
              label={
                leftPanelOpen
                  ? "Скрыть список чатов (Ctrl+Shift+B)"
                  : "Показать список чатов (Ctrl+Shift+B)"
              }
              className="desktop-panel-toggle"
              onClick={() => setLeftPanelOpen((value) => !value)}
              ariaControls="conversation-panel"
              ariaExpanded={leftPanelOpen}
            >
              {leftPanelOpen ? (
                <PanelLeftClose size={19} />
              ) : (
                <PanelLeftOpen size={19} />
              )}
            </IconButton>
            <IconButton
              label="Назад к чатам"
              className="mobile-back"
              onClick={() => setMobileView("list")}
            >
              <ArrowLeft size={19} />
            </IconButton>

            <Avatar
              initials={selected.initials}
              color={selected.color}
              online={selected.online}
              src={selected.avatarUrl}
              presenceState={selected.presenceState}
              statusEmoji={selected.statusEmoji}
              accentColor={selected.accentColor}
              badge={selected.profileBadge}
            />
            <button
              type="button"
              className="chat-identity"
              onClick={() => setDetailsOpen((value) => !value)}
            >
              <span>
                <strong>{selected.title}</strong>
              </span>
              <small>
                {selectedClient ? "CLIENT · EXTERNAL" : selected.kind === "group"
                  ? `${selectedMembers.length} участника`
                  : selected.statusEmoji && selected.statusEmoji.trim()
                    ? `${selected.statusEmoji} ${selected.online ? "в сети" : "недавно"}`
                    : selected.online
                    ? "в сети"
                    : "недавно был(а)"}
              </small>
            </button>

            <div className="header-security">
              <LockKeyhole size={13} />
              {selected.kind === "direct" ? "Личный диалог" : "Группа"}
            </div>

            <div className="header-actions">
              <IconButton
                className="desktop-call-action"
                label={canStartCall ? "Начать видеозвонок" : callUnavailableLabel}
                disabled={featureFlags.calls === false}
                onClick={() => beginCall("video")}
              >
                <Video size={18} />
              </IconButton>
              <IconButton
                className="desktop-call-action"
                label={canStartCall ? "Начать аудиозвонок" : callUnavailableLabel}
                disabled={featureFlags.calls === false}
                onClick={() => beginCall("audio")}
              >
                <Phone size={18} />
              </IconButton>
              <IconButton
                className="conversation-pin-action"
                label={
                  selectedConversationIsPinned
                    ? "Открепить чат с главного экрана"
                    : pinnedConversationIds.length >= 8
                      ? "Можно закрепить не больше восьми чатов"
                      : "Закрепить чат на главном экране"
                }
                active={selectedConversationIsPinned}
                disabled={selectedConversationPinDisabled}
                onClick={toggleSelectedConversationPin}
              >
                {selectedConversationIsPinned ? (
                  <PinOff size={18} />
                ) : (
                  <Pin size={18} />
                )}
              </IconButton>
              <div
                className="mobile-call-actions"
                role="group"
                aria-label="Начать звонок"
              >
                <button
                  type="button"
                  className="mobile-call-launch mobile-call-launch-video"
                  aria-label={
                    canStartCall ? "Начать видеозвонок" : callUnavailableLabel
                  }
                  title={
                    canStartCall ? "Начать видеозвонок" : callUnavailableLabel
                  }
                  disabled={featureFlags.calls === false}
                  onClick={() => beginCall("video")}
                >
                  <Video size={18} />
                </button>
                <button
                  type="button"
                  className="mobile-call-launch mobile-call-launch-audio"
                  aria-label={
                    canStartCall ? "Начать аудиозвонок" : callUnavailableLabel
                  }
                  title={
                    canStartCall ? "Начать аудиозвонок" : callUnavailableLabel
                  }
                  disabled={featureFlags.calls === false}
                  onClick={() => beginCall("audio")}
                >
                  <Phone size={18} />
                </button>
              </div>
              <IconButton
                className="conversation-search-action"
                label="Поиск в переписке"
                active={messageSearchOpen}
                onClick={() => {
                  setMessageSearchOpen((value) => !value);
                  setMessageQuery("");
                }}
              >
                <Search size={18} />
              </IconButton>
              <IconButton
                className="conversation-info-action"
                label={
                  detailsOpen
                    ? "Скрыть информацию о чате (Ctrl+Shift+I)"
                    : "Показать информацию о чате (Ctrl+Shift+I)"
                }
                active={detailsOpen}
                onClick={() => setDetailsOpen((value) => !value)}
                ariaControls="conversation-context-panel"
                ariaExpanded={detailsOpen}
              >
                <Info size={18} />
              </IconButton>
            </div>
          </header>

          {selected.crm && (
            <button type="button" className="crm-context-trigger" onClick={() => setDetailsOpen(true)} aria-controls="conversation-context-panel" aria-expanded={detailsOpen}>
              <Link2 size={16} /><span>Связано с CRM · {selected.crm.entityType}</span><ChevronRight size={16} />
            </button>
          )}

          {selectedPinnedMessage && (
            <button
              type="button"
              className="pinned-message pinned-topic-banner"
              onClick={scrollToPinnedMessage}
              aria-label="Перейти к закреплённой теме"
            >
              <span
                className="pin-icon pinned-topic-icon"
                aria-hidden="true"
              >
                <Pin size={15} />
              </span>
              <span className="pinned-topic-copy">
                <strong className="pinned-topic-title">
                  Закреплённая тема · {selectedPinnedMessage.sender.displayName}
                </strong>
                <small className="pinned-topic-excerpt">
                  {selectedPinnedMessage.body ||
                    (selectedPinnedMessage.kind === "video"
                      ? "Видеосообщение"
                      : selectedPinnedMessage.kind === "voice"
                        ? "Голосовое сообщение"
                        : selectedPinnedMessage.kind === "file"
                          ? "Файл"
                          : "Сообщение")}
                </small>
              </span>
              <ChevronRight
                className="pinned-topic-chevron"
                size={16}
                aria-hidden="true"
              />
            </button>
          )}

          {messageSearchOpen && (
            <div className="message-search-panel">
              <Search size={17} aria-hidden="true" />
              <input
                autoFocus
                value={messageQuery}
                onChange={(event) => setMessageQuery(event.target.value)}
                placeholder="Поиск по сообщениям и авторам"
                aria-label="Поиск по сообщениям"
              />
              <span>
                {normalizedMessageQuery
                  ? `${visibleMessages.length} найдено`
                  : `${messages.length} сообщений`}
              </span>
              <IconButton
                label="Закрыть поиск"
                onClick={() => {
                  setMessageSearchOpen(false);
                  setMessageQuery("");
                }}
              >
                <X size={17} />
              </IconButton>
            </div>
          )}

          <div className="message-scroll" ref={messageViewportRef} onScroll={onMessageScroll} tabIndex={0} role="region" aria-label="История сообщений">
            <div className="classification-watermark" aria-hidden="true">
              <span>
                DChat
              </span>
              <span>{displayUserName}</span>
            </div>

            {selected.id === emptyWorkspaceConversation.id ? (
              <div className="empty-workspace-card">
                <span className="brand-mark" aria-hidden="true">
                  D
                </span>
                <strong>{customer ? "Пока нет доступных клиентских чатов" : "Начните первый разговор"}</strong>
                <small>
                  {customer ? "Откройте ссылку приглашения." : "Создайте личный диалог или группу и добавьте участников."}
                </small>
                {!customer && <button
                  type="button"
                  className="primary-action"
                  disabled={readOnly && !backendAdapter.createChat}
                  onClick={openNewConversationDialog}
                >
                  <CirclePlus size={18} />
                  Создать чат
                </button>}
              </div>
            ) : (
              (messageCursorsByChat[selected.id] ||
                loadingMessageChatIds.includes(selected.id)) && (
                <button
                  type="button"
                  className="load-history"
                  disabled={loadingMessageChatIds.includes(selected.id)}
                  onClick={() =>
                    void loadConversationMessagePage(
                      selected.id,
                      messageCursorsByChat[selected.id] ?? null,
                      true,
                    )
                  }
                >
                  {loadingMessageChatIds.includes(selected.id)
                    ? "Загружаем историю…"
                    : "Загрузить более ранние сообщения"}
                </button>
              )
            )}

            {selected.id !== emptyWorkspaceConversation.id && (
              <>
                <div className="day-divider">
                  <span>Сегодня</span>
                </div>

                <div className="message-stack" ref={messageContentRef}>
              {visibleMessages.length > 0 ? (
                visibleMessages.map((message) =>
                  message.system ? (
                  <div key={message.id} className="system-message">
                    <ShieldCheck size={15} />
                    <span>{message.text}</span>
                    <time>{message.time}</time>
                  </div>
                ) : (
                  <article
                    key={message.id}
                    className={`message-row ${message.own ? "own" : ""}`}
                    data-message-id={message.id}
                    tabIndex={0}
                    aria-label={`Сообщение от ${message.author}. Откройте контекстное меню клавишами Shift+F10.`}
                    onContextMenu={(event) =>
                      handleMessageContextMenu(event, message)
                    }
                    onKeyDown={(event) => handleMessageKeyDown(event, message)}
                    onPointerDown={(event) =>
                      startMessageLongPress(event, message)
                    }
                    onPointerMove={moveMessageLongPress}
                    onPointerUp={clearLongPress}
                    onPointerCancel={clearLongPress}
                  >
                    {!message.own && (
                      <Avatar
                        initials={message.initials}
                        color={message.color}
                        size="small"
                        src={message.avatarUrl}
                        presenceState={message.presenceState}
                        accentColor={message.accentColor}
                      />
                    )}
                    <div className="message-cluster">
                      <div
                        className={`message-bubble ${
                          message.sticker ? "is-sticker" : ""
                        } ${
                          message.media?.kind === "video"
                            ? "is-video-message"
                            : ""
                        }`}
                      >
                        {!message.own && (
                          <strong className={`author author-${message.color}`}>
                            {message.author}
                          </strong>
                        )}
                        {message.forwardedFrom && (
                          <span className="forwarded-label">
                            <Forward size={12} />
                            Переслано
                            {message.forwardedFrom.author
                              ? ` от ${message.forwardedFrom.author}`
                              : ""}
                          </span>
                        )}
                        {message.replyTo && (
                          <button
                            type="button"
                            className="reply-quote"
                            onClick={() => {
                              const target = document.querySelector<HTMLElement>(
                                `[data-message-id="${CSS.escape(
                                  message.replyTo!.id,
                                )}"]`,
                              );
                              if (target) {
                                target.scrollIntoView({
                                  behavior: "smooth",
                                  block: "center",
                                });
                                target.classList.add("is-highlighted");
                                window.setTimeout(
                                  () => target.classList.remove("is-highlighted"),
                                  1400,
                                );
                              } else {
                                showToast("Исходное сообщение находится выше в истории");
                              }
                            }}
                          >
                            <strong>{message.replyTo.author}</strong>
                            <span>{message.replyTo.text}</span>
                          </button>
                        )}
                        {message.sticker ? (
                          <div
                            className={`sticker-message sticker-${message.sticker.tone}`}
                            role="img"
                            aria-label={`Стикер: ${message.sticker.label}`}
                          >
                            {message.sticker.art ? (
                              <Image
                                src={message.sticker.art}
                                alt=""
                                width={180}
                                height={180}
                                unoptimized
                                aria-hidden="true"
                              />
                            ) : (
                              <span aria-hidden="true">
                                {message.sticker.emoji}
                              </span>
                            )}
                            <small>{message.sticker.label}</small>
                          </div>
                        ) : !message.media && message.text && message.text !== message.attachment?.name ? (
                          <p>{message.text}</p>
                        ) : null}

                        <PrivateMedia src={message.media?.url ?? message.attachment?.url}>{url => <>
                        {message.media?.kind === "voice" && (
                          <div className="voice-message">
                            <span className="voice-orb" aria-hidden="true">
                              <Mic size={17} />
                            </span>
                            <audio
                              controls
                              preload="metadata"
                              src={url}
                              aria-label={`Голосовое сообщение от ${message.author}`}
                            />
                            <small>
                              {formatDuration(
                                (message.media.durationMs ?? 0) / 1000,
                              )}
                            </small>
                          </div>
                        )}

                        {message.media?.kind === "video" && (
                          <VideoNote
                            src={url}
                            durationMs={message.media.durationMs}
                            author={message.author}
                          />
                        )}

                        {message.attachment?.kind === "image" &&
                        url ? (
                          <button
                            type="button"
                            className="photo-message"
                            onClick={() =>
                              setMediaPreview({
                                url: url,
                                name: message.attachment!.name,
                              })
                            }
                            aria-label={`Открыть фото ${message.attachment.name}`}
                          >
                            <Image
                              src={url}
                              alt={message.attachment.name}
                              width={640}
                              height={480}
                              sizes="(max-width: 640px) 78vw, 420px"
                              unoptimized
                            />
                            <span>{message.attachment.meta}</span>
                          </button>
                        ) : message.attachment ? (
                          <a
                            className="attachment-card"
                            href={url} download={readOnly ? message.attachment.name : undefined}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Открыть файл ${message.attachment.name}`}
                          >
                            <span>
                              <FileText size={20} />
                            </span>
                            <span>
                              <strong>{message.attachment.name}</strong>
                              <small>{message.attachment.meta}</small>
                            </span>
                            {url ? (
                              <ExternalLink size={16} />
                            ) : (
                              <ChevronRight size={16} />
                            )}
                          </a>
                        ) : null}

                        </>}</PrivateMedia>

                        <span className="message-meta">
                          <time>{message.time}</time>
                          {message.own &&
                            (message.status === "read" ? (
                              <CheckCheck
                                size={15}
                                aria-label="Прочитано"
                              />
                            ) : message.status === "pending" ? (
                              <Clock3
                                size={14}
                                aria-label="Отправляется"
                              />
                            ) : message.status === "failed" ? (
                              <X
                                className="message-failed"
                                size={14}
                                aria-label="Не отправлено"
                              />
                            ) : (
                              <Check size={15} aria-label="Отправлено" />
                            ))}
                        </span>
                      </div>

                      <div
                        className={`reaction-row ${
                          message.own ? "reaction-own" : ""
                        }`}
                      >
                          {(message.reactions ?? []).map((reaction) => (
                            <button
                              type="button"
                              key={`${message.id}-${reaction.emoji}`}
                              className={reaction.mine ? "mine" : ""}
                              disabled={readOnly && !backendAdapter.toggleReaction}
                              onClick={() =>
                                toggleReaction(
                                  selected.id,
                                  message.id,
                                  reaction.emoji,
                                )
                              }
                              aria-label={`Реакция ${reaction.emoji}: ${reaction.count}`}
                            >
                              {reaction.emoji} <span>{reaction.count}</span>
                            </button>
                          ))}
                          {canManageSelectedPin && (
                            <button
                              type="button"
                              className={`message-pin-action ${
                                selectedPinnedMessage?.id === message.id
                                  ? "mine"
                                  : ""
                              }`}
                              disabled={
                                pinBusyConversationIds.includes(selected.id) ||
                                message.id.startsWith("local-") ||
                                message.status === "pending" ||
                                message.status === "failed" ||
                                (message.recordStatus !== undefined &&
                                  message.recordStatus !== "visible" &&
                                  message.recordStatus !== "edited")
                              }
                              aria-label={
                                selectedPinnedMessage?.id === message.id
                                  ? "Открепить тему"
                                  : "Закрепить тему"
                              }
                              aria-pressed={
                                selectedPinnedMessage?.id === message.id
                              }
                              title={
                                selectedPinnedMessage?.id === message.id
                                  ? "Открепить тему"
                                  : "Закрепить тему"
                              }
                              onClick={() =>
                                void updatePinnedMessage(
                                  selectedPinnedMessage?.id === message.id
                                    ? null
                                    : message,
                                )
                              }
                            >
                              {selectedPinnedMessage?.id === message.id ? (
                                <PinOff size={14} />
                              ) : (
                                <Pin size={14} />
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            className="add-reaction"
                            disabled={readOnly && !backendAdapter.toggleReaction}
                            aria-label="Добавить реакцию"
                            onClick={() =>
                              setReactionPickerFor((current) =>
                                current === message.id ? null : message.id,
                              )
                            }
                          >
                            <SmilePlus size={14} />
                          </button>
                          {reactionPickerFor === message.id && (
                            <span className="reaction-picker">
                              {["👍", "🔥", "💡", "✅", "🎉"].map((emoji) => (
                                <button
                                  type="button"
                                  key={emoji}
                                  onClick={() =>
                                    toggleReaction(
                                      selected.id,
                                      message.id,
                                      emoji,
                                    )
                                  }
                                  aria-label={`Поставить реакцию ${emoji}`}
                                >
                                  {emoji}
                                </button>
                              ))}
                            </span>
                          )}
                        </div>
                    </div>
                  </article>
                  ),
                )
              ) : (
                <div className="empty-messages">
                  {normalizedMessageQuery ? (
                    <>
                      <Search size={26} />
                      <strong>Совпадений нет</strong>
                      <span>Попробуйте изменить запрос</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck size={26} />
                      <strong>Чат создан</strong>
                      <span>Отправьте первое сообщение участникам</span>
                    </>
                  )}
                </div>
              )}
                </div>
              </>
            )}
          </div>

          {(!readOnly || Boolean(backendAdapter.sendMessage)) && (
          <form
            ref={composerPickerRef}
            className="composer-wrap"
            onSubmit={sendMessage}
          >
            <input
              ref={fileInputRef}
              className="visually-hidden"
              type="file"
              disabled={mediaUnavailable}
              accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.png,.jpg,.jpeg,.gif,.webp,.mp3,.mp4,.webm"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                void selectAttachment(file);
                event.target.value = "";
              }}
            />
            {replyingTo && (
              <div className="composer-reply">
                <span className="composer-reply-icon">
                  <Reply size={17} />
                </span>
                <span>
                  <strong>Ответ {replyingTo.author}</strong>
                  <small>{replyingTo.text}</small>
                </span>
                <IconButton
                  label="Отменить ответ"
                  onClick={() => setReplyingTo(null)}
                >
                  <X size={17} />
                </IconButton>
              </div>
            )}
            {pendingAttachment && (
              <section className="pending-attachment" aria-live="polite">
                <span className="pending-attachment-icon">
                  <FileText size={21} />
                </span>
                <span>
                  <strong>{pendingAttachment.originalFile.name}</strong>
                  <small>
                    {attachmentProcessing
                      ? "Подготавливаем фото…"
                      : `${formatFileSize(pendingAttachment.file.size)} · готово к отправке`}
                  </small>
                </span>
                {pendingAttachment.originalFile.type.startsWith("image/") && (
                  <span className="photo-send-mode" role="group" aria-label="Качество фото">
                    <button
                      type="button"
                      className={pendingAttachment.sendMode === "compressed" ? "active" : ""}
                      disabled={!pendingAttachment.compressedFile || attachmentUploading}
                      onClick={() =>
                        setPendingAttachment((current) =>
                          current?.compressedFile
                            ? {
                                ...current,
                                file: current.compressedFile,
                                sendMode: "compressed",
                              }
                            : current,
                        )
                      }
                    >
                      Сжатое
                    </button>
                    <button
                      type="button"
                      className={pendingAttachment.sendMode === "original" ? "active" : ""}
                      disabled={attachmentUploading}
                      onClick={() =>
                        setPendingAttachment((current) =>
                          current
                            ? {
                                ...current,
                                file: current.originalFile,
                                sendMode: "original",
                              }
                            : current,
                        )
                      }
                    >
                      Оригинал
                    </button>
                  </span>
                )}
                <IconButton
                  label="Убрать вложение"
                  disabled={attachmentUploading}
                  onClick={() => {
                    setPendingAttachment(null);
                    setAttachmentProcessing(false);
                  }}
                >
                  <X size={17} />
                </IconButton>
              </section>
            )}
            {(recordingRequestKind || recordingKind || pendingMedia || mediaError) && (
              <section
                className={`media-recorder ${
                  recordingRequestKind === "video" ||
                  recordingKind === "video" ||
                  pendingMedia?.kind === "video"
                    ? "is-video"
                    : "is-voice"
                }`}
                aria-live="polite"
              >
                {recordingRequestKind && !recordingKind && (
                  <div className="recorder-copy">
                    <strong>
                      {recordingRequestKind === "video"
                        ? "Подключаем камеру и микрофон"
                        : "Подключаем микрофон"}
                    </strong>
                    <span>Подтвердите разрешение браузера</span>
                  </div>
                )}
                {recordingKind === "video" && (
                  <div className="recorder-video-live">
                    <video
                      ref={recorderVideoRef}
                      muted
                      autoPlay
                      playsInline
                      aria-label="Предпросмотр записываемого видеосообщения"
                    />
                    <span>REC</span>
                  </div>
                )}
                {recordingKind === "voice" && (
                  <div className="voice-wave" aria-hidden="true">
                    {Array.from({ length: 18 }).map((_, index) => (
                      <i key={index} style={{ animationDelay: `${index * 42}ms` }} />
                    ))}
                  </div>
                )}
                {recordingKind && (
                  <div className="recorder-copy">
                    <strong>
                      {recordingKind === "video"
                        ? "Записываем видеосообщение"
                        : "Записываем голос"}
                    </strong>
                    <span>
                      {formatDuration(recordingSeconds)}
                      {recordingKind === "video" ? " / 01:00" : " / 03:00"}
                    </span>
                  </div>
                )}
                {pendingMedia?.kind === "voice" && (
                  <div className="pending-voice">
                    <span className="voice-orb">
                      <Mic size={18} />
                    </span>
                    <audio
                      controls
                      preload="metadata"
                      src={pendingMedia.url}
                      aria-label="Предпросмотр голосового сообщения"
                    />
                    <small>
                      {formatDuration(pendingMedia.durationMs / 1000)}
                    </small>
                  </div>
                )}
                {pendingMedia?.kind === "video" && (
                  <div className="pending-video">
                    <VideoNote
                      src={pendingMedia.url}
                      durationMs={pendingMedia.durationMs}
                      author={displayUserName}
                      compact
                    />
                  </div>
                )}
                {pendingMedia && (
                  <div className="recorder-copy">
                    <strong>Запись готова</strong>
                    <span>
                      {mediaUploading
                        ? "Загрузка…"
                        : "Просмотрите перед отправкой"}
                    </span>
                  </div>
                )}
                {mediaError && (
                  <div className="media-error">
                    <strong>
                      {mediaErrorTitle(
                        mediaError,
                        Boolean(pendingMedia || pendingAttachment),
                      )}
                    </strong>
                    <span>{mediaError}</span>
                  </div>
                )}
                <div className="recorder-actions">
                  {recordingRequestKind && !recordingKind ? (
                    <button
                      type="button"
                      className="recorder-cancel"
                      onClick={cancelMediaRecording}
                    >
                      <X size={17} />
                      Отменить запрос
                    </button>
                  ) : recordingKind ? (
                    <>
                      <button
                        type="button"
                        className="recorder-cancel"
                        onClick={cancelMediaRecording}
                      >
                        <Trash2 size={17} />
                        Отменить
                      </button>
                      <button
                        type="button"
                        className="recorder-stop"
                        onClick={stopMediaRecording}
                      >
                        <span />
                        Готово
                      </button>
                    </>
                  ) : pendingMedia ? (
                    <>
                      <button
                        type="button"
                        className="recorder-cancel"
                        disabled={mediaUploading}
                        onClick={() => discardPendingMedia()}
                      >
                        <Trash2 size={17} />
                        Удалить
                      </button>
                      <button
                        type="button"
                        className="recorder-send"
                        disabled={mediaUploading || selected.canPost === false}
                        onClick={() => void uploadPendingMedia()}
                      >
                        <Send size={17} />
                        {mediaUploading ? "Загрузка…" : "Отправить"}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="recorder-cancel"
                      onClick={() => setMediaError("")}
                    >
                      <X size={17} />
                      Закрыть
                    </button>
                  )}
                </div>
              </section>
            )}
            {composerPickerOpen && (
              <section
                id="composer-sticker-picker"
                className="composer-picker"
                role="dialog"
                aria-label="Эмодзи и стикеры"
              >
                <header className="picker-header">
                  <div role="tablist" aria-label="Тип контента">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={composerPickerTab === "emoji"}
                      className={
                        composerPickerTab === "emoji" ? "is-active" : ""
                      }
                      onClick={() => {
                        setComposerPickerTab("emoji");
                        setPickerQuery("");
                      }}
                    >
                      <Smile size={17} />
                      Эмодзи
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={composerPickerTab === "stickers"}
                      className={
                        composerPickerTab === "stickers" ? "is-active" : ""
                      }
                      onClick={() => {
                        setComposerPickerTab("stickers");
                        setPickerQuery("");
                      }}
                    >
                      <Sticker size={17} />
                      Стикеры
                    </button>
                  </div>
                  <button
                    type="button"
                    className="picker-close"
                    onClick={() => setComposerPickerOpen(false)}
                    aria-label="Закрыть меню эмодзи и стикеров"
                  >
                    <X size={17} />
                  </button>
                </header>

                <label className="picker-search">
                  <Search size={16} aria-hidden="true" />
                  <input
                    autoFocus
                    value={pickerQuery}
                    onChange={(event) =>
                      setPickerQuery(event.target.value.slice(0, 80))
                    }
                    placeholder={
                      composerPickerTab === "stickers"
                        ? "Найти стикер"
                        : "Вставьте эмодзи для поиска"
                    }
                    aria-label={
                      composerPickerTab === "stickers"
                        ? "Поиск стикеров"
                        : "Поиск эмодзи"
                    }
                  />
                  {pickerQuery && (
                    <button
                      type="button"
                      onClick={() => setPickerQuery("")}
                      aria-label="Очистить поиск"
                    >
                      <X size={15} />
                    </button>
                  )}
                </label>

                {composerPickerTab === "stickers" ? (
                  <>
                    <nav
                      className="picker-categories"
                      aria-label="Категории стикеров"
                    >
                      {stickerCategories.map((category) => (
                        <button
                          type="button"
                          key={category.id}
                          className={
                            stickerCategory === category.id ? "is-active" : ""
                          }
                          onClick={() => {
                            setStickerCategory(category.id);
                            setPickerQuery("");
                          }}
                          aria-label={category.label}
                          title={category.label}
                        >
                          <span aria-hidden="true">{category.icon}</span>
                        </button>
                      ))}
                    </nav>
                    <div
                      className="sticker-grid"
                      aria-live="polite"
                      aria-label="Доступные стикеры"
                    >
                      {visibleStickers.length > 0 ? (
                        visibleStickers.map((sticker) => (
                          <button
                            type="button"
                            key={sticker.id}
                            className={`sticker-tile sticker-${sticker.tone}`}
                            onClick={() => sendSticker(sticker)}
                            aria-label={`Отправить стикер «${sticker.label}»`}
                            title={sticker.label}
                          >
                            <Image
                              src={sticker.art}
                              alt=""
                              width={128}
                              height={128}
                              unoptimized
                              aria-hidden="true"
                            />
                            <small>{sticker.label}</small>
                          </button>
                        ))
                      ) : (
                        <div className="picker-empty">
                          <Sticker size={24} />
                          <strong>
                            {stickerCategory === "recent"
                              ? "Недавних стикеров пока нет"
                              : "Стикеры не найдены"}
                          </strong>
                          <span>
                            {stickerCategory === "recent"
                              ? "Отправленные стикеры появятся здесь"
                              : "Попробуйте другой запрос"}
                          </span>
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <nav
                      className="picker-categories"
                      aria-label="Категории эмодзи"
                    >
                      {emojiGroups.map((group) => (
                        <button
                          type="button"
                          key={group.id}
                          className={
                            emojiCategory === group.id ? "is-active" : ""
                          }
                          onClick={() => {
                            setEmojiCategory(group.id);
                            setPickerQuery("");
                          }}
                          aria-label={group.label}
                          title={group.label}
                        >
                          <span aria-hidden="true">{group.icon}</span>
                        </button>
                      ))}
                    </nav>
                    <div className="emoji-grid" aria-label="Доступные эмодзи">
                      {visibleEmoji.length > 0 ? (
                        visibleEmoji.map((emoji, index) => (
                          <button
                            type="button"
                            key={`${activeEmojiGroup.id}-${emoji}-${index}`}
                            onClick={() =>
                              setDraft((value) =>
                                `${value}${
                                  value && !value.endsWith(" ") ? " " : ""
                                }${emoji}`,
                              )
                            }
                            aria-label={`Добавить эмодзи ${emoji}`}
                          >
                            {emoji}
                          </button>
                        ))
                      ) : (
                        <div className="picker-empty">
                          <Smile size={24} />
                          <strong>Эмодзи не найден</strong>
                          <span>Выберите категорию или очистите поиск</span>
                        </div>
                      )}
                    </div>
                  </>
                )}

                <footer className="picker-footer">
                  <span>
                    {composerPickerTab === "stickers"
                      ? "Стикер отправится сразу и сохранится в истории"
                      : "Эмодзи добавится в поле сообщения"}
                  </span>
                  <kbd>Alt S</kbd>
                </footer>
              </section>
            )}
            <div className="composer">
              <IconButton
                label="Прикрепить файл"
                disabled={
                  mediaUnavailable || attachmentUploading || attachmentProcessing || selected.canPost === false
                }
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip size={20} />
              </IconButton>
              <textarea
                ref={composerInputRef}
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value.slice(0, 4000));
                }}
                onKeyDown={handleComposerKeyDown}
                placeholder={
                  selected.canPost === false
                    ? "Отправка сообщений отключена"
                    : "Aa"
                }
                aria-label="Текст сообщения"
                rows={1}
                disabled={selected.canPost === false}
              />
              <IconButton
                label="Открыть эмодзи и стикеры (Alt+S)"
                active={composerPickerOpen}
                disabled={readOnly}
                onClick={() => setComposerPickerOpen((value) => !value)}
                ariaControls="composer-sticker-picker"
                ariaExpanded={composerPickerOpen}
              >
                <Smile size={20} />
              </IconButton>
              {!draft.trim() && !pendingAttachment && (
                <IconButton
                  label="Записать видеосообщение"
                  active={
                    recordingKind === "video" ||
                    recordingRequestKind === "video"
                  }
                  disabled={
                    videoDisabled ||
                    selected.canPost === false ||
                    mediaUploading ||
                    Boolean(recordingKind || recordingRequestKind)
                  }
                  className={
                    videoDisabled ? "feature-off" : ""
                  }
                  onClick={() => void startMediaRecording("video")}
                >
                  <Video size={20} />
                </IconButton>
              )}
              {draft.trim() || pendingAttachment ? (
                <button
                  type="submit"
                  className="send-button"
                  disabled={attachmentUploading || attachmentProcessing}
                  aria-label={
                    pendingAttachment ? "Отправить файл" : "Отправить сообщение"
                  }
                >
                  {attachmentUploading ? <Clock3 size={19} /> : <Send size={19} />}
                </button>
              ) : (
                <IconButton
                  label={
                    recordingKind === "voice"
                      ? "Завершить и отправить запись"
                      : "Записать голосовое сообщение"
                  }
                  active={recordingKind === "voice"}
                  disabled={Boolean(
                    voiceDisabled ||
                      selected.canPost === false ||
                      mediaUploading ||
                      recordingRequestKind ||
                      (recordingKind && recordingKind !== "voice"),
                  )}
                  onClick={() => {
                    if (recordingKind === "voice") {
                      stopMediaRecording();
                    } else {
                      void startMediaRecording("voice");
                    }
                  }}
                >
                  {recordingKind === "voice" ? (
                    <MicOff size={20} />
                  ) : (
                    <Mic size={20} />
                  )}
                </IconButton>
              )}
            </div>
            <span className="composer-note">
              <LockKeyhole size={12} />
              DChat · на связи
            </span>
          </form>
          )}
            </>
          ) : (
            <div
              className="workspace-placeholder"
              role={workspaceError ? "alert" : "status"}
              aria-live="polite"
            >
              <div className="empty-workspace-card">
                <span className="brand-mark" aria-hidden="true">
                  D
                </span>
                <strong>
                  {workspaceLoading
                    ? "Загружаем чаты…"
                    : workspaceError
                      ? workspaceError.title
                      : conversationItems.length === 0
                        ? customer ? "Нет доступных клиентских чатов" : "Начните первый разговор"
                        : "Выберите чат"}
                </strong>
                <small>
                  {workspaceLoading
                    ? "Синхронизируем список разговоров и сообщения."
                    : workspaceError
                      ? workspaceError.message
                      : conversationItems.length === 0
                        ? customer ? "Откройте ссылку приглашения." : "Создайте личный диалог или группу и добавьте участников."
                        : "Откройте нужный разговор из списка слева — DChat не выбирает его за вас."}
                </small>
                {workspaceError ? (
                  <div className="workspace-state-actions">
                    <button
                      type="button"
                      className="primary-action"
                      onClick={() =>
                        setWorkspaceLoadAttempt((attempt) => attempt + 1)
                      }
                    >
                      Повторить загрузку
                    </button>
                    {(workspaceError.kind === "signed-out" ||
                      workspaceError.kind === "access") &&
                      onRequestSignOut && (
                        <button
                          type="button"
                          className="workspace-secondary-action"
                          onClick={onRequestSignOut}
                        >
                          Сменить аккаунт
                        </button>
                      )}
                  </div>
                ) : !customer && (!readOnly || backendAdapter.createChat) && !workspaceLoading && conversationItems.length === 0 ? (
                  <button
                    type="button"
                    className="primary-action"
                    onClick={openNewConversationDialog}
                  >
                    <CirclePlus size={18} />
                    Создать чат
                  </button>
                ) : null}
              </div>
            </div>
          )}
        </section>

        <aside className="context-panel" id="conversation-context-panel">
          <header>
            <span>
              <small>Контекст разговора</small>
              <strong>{selected.title}</strong>
            </span>
            <IconButton
              label="Закрыть панель"
              className="context-close"
              onClick={() => setDetailsOpen(false)}
            >
              <X size={18} />
            </IconButton>
            {canDeleteSelectedConversation && (
              <IconButton
                label="Удалить чат"
                className="danger-icon"
                onClick={() => void deleteSelectedConversation()}
              >
                <Trash2 size={18} />
              </IconButton>
            )}
          </header>

          {selected.crm && (
            <section className="crm-context-card" aria-label="Связь с CRM">
              <h3><Link2 size={17} />Контекст CRM</h3>
              <p>{selected.crm.entityType}</p>
              <code>{selected.crm.entityId}</code>
              <p>Детали связанной записи доступны в вашей CRM. Переписка и её участники управляются отдельно.</p>
            </section>
          )}

          <div className="context-hero">
            <Avatar
              initials={selected.initials}
              color={selected.color}
              size="large"
              online={selected.online}
              src={selected.avatarUrl}
              presenceState={selected.presenceState}
              statusEmoji={selected.statusEmoji}
              accentColor={selected.accentColor}
              badge={selected.profileBadge}
            />
            <strong>{selected.title}</strong>
            <span>
              {selected.kind === "direct"
                ? "Личный диалог"
                : `${selectedMembers.length} участника · группа`}
            </span>
            <div>
              <button
                type="button"
                className={selected.muted ? "is-active" : ""}
                disabled={mutingConversationIds.includes(selected.id)}
                onClick={() => void toggleSelectedMuted()}
              >
                <Bell size={17} />
                <small>{selected.muted ? "Без звука" : "Уведомления"}</small>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMessageSearchOpen(true);
                  setDetailsOpen(false);
                }}
              >
                <Search size={17} />
                <small>Поиск</small>
              </button>
              <button
                type="button"
                disabled={readOnly}
                onClick={archiveSelectedConversation}
              >
                <Archive size={17} />
                <small>Архив</small>
              </button>
            </div>
          </div>

          <section className="context-section">
            <div className="section-title">
              <span>
                <Users size={16} />
                Участники
              </span>
              {canManageSelectedConversation && selected.kind !== "direct" && (
                <button
                  type="button"
                  aria-label="Добавить участника"
                  onClick={openMemberDialog}
                >
                  <CirclePlus size={16} />
                </button>
              )}
            </div>
            <div className="member-list">
              {[
                ...selectedMembers.map((member) => ({
                  initials: initialsFor(member.displayName),
                  name: member.displayName,
                  id: member.id,
                  member,
                  role: selectedClient && member.conversationRole === "guest" ? "Клиент · GUEST" : conversationRoleLabel[member.conversationRole],
                  color: colorFor(member.id),
                  avatarUrl: member.avatarUrl,
                  presenceState: member.presenceState,
                  statusEmoji: member.statusEmoji,
                  accentColor: member.accentColor,
                  profileBadge: member.profileBadge,
                })),
              ].map(
                ({
                  id,
                  member,
                  initials,
                  name,
                  role,
                  color,
                  avatarUrl,
                  presenceState,
                  statusEmoji,
                  accentColor,
                  profileBadge,
                }) => (
                <button
                  type="button"
                  key={id}
                  className={
                    canManageSelectedConversation &&
                    id !== apiViewerId &&
                    member.conversationRole !== "owner"
                      ? "can-remove"
                      : ""
                  }
                  onClick={() =>
                    canManageSelectedConversation &&
                    id !== apiViewerId &&
                    member.conversationRole !== "owner"
                      ? void removeSelectedMember(member)
                      : showToast(`${name} · ${role}`)
                  }
                >
                  <Avatar
                    initials={initials}
                    color={color}
                    size="small"
                    src={avatarUrl}
                    presenceState={presenceState}
                    statusEmoji={statusEmoji}
                    accentColor={accentColor}
                    badge={profileBadge}
                  />
                  <span>
                    <strong>{name}</strong>
                    <small>{role}</small>
                  </span>
                  {canManageSelectedConversation &&
                  id !== apiViewerId &&
                  member.conversationRole !== "owner" ? (
                    <Trash2 size={15} />
                  ) : (
                    <ChevronRight size={15} />
                  )}
                </button>
              ))}
            </div>
          </section>

          <section className="context-section context-links">
            <button
              type="button"
              disabled={mediaUnavailable}
              onClick={() => void openConversationResources("files")}
            >
              <span className="context-icon violet">
                <FileText size={17} />
              </span>
              <span>
                <strong>Файлы и медиа</strong>
                <small>
                  {loadedMediaCount > 0
                    ? `${loadedMediaCount} в загруженной истории`
                    : "Открыть материалы"}
                </small>
              </span>
              <ChevronRight size={16} />
            </button>
            <button
              type="button"
              disabled={mediaUnavailable}
              onClick={() => void openConversationResources("links")}
            >
              <span className="context-icon mint">
                <Link2 size={17} />
              </span>
              <span>
                <strong>Ссылки</strong>
                <small>
                  {loadedLinkCount > 0
                    ? `${loadedLinkCount} в загруженной истории`
                    : "Открыть список"}
                </small>
              </span>
              <ChevronRight size={16} />
            </button>
            <button
              type="button"
              onClick={() => showToast("История доступа записана в аудит")}
            >
              <span className="context-icon amber">
                <Clock3 size={17} />
              </span>
              <span>
                <strong>История доступа</strong>
                <small>Без нарушений</small>
              </span>
              <ChevronRight size={16} />
            </button>
          </section>

          <footer className="context-security">
            <ShieldCheck size={17} />
            <span>
              <strong>Контроль доступа активен</strong>
              <small>
                {readOnly ? selectedClient ? "CLIENT · EXTERNAL" : "Доступ по участию в чате" : `Уровень: ${selected.securityLevel ?? "standard"} · аудит включён`}
              </small>
            </span>
          </footer>
        </aside>

        {detailsOpen && (
          <button
            type="button"
            className="context-backdrop"
            aria-label="Закрыть панель информации"
            onClick={() => setDetailsOpen(false)}
          />
        )}
      </section>

      {directoryOpen && (
        <div className="modal-layer">
          <button
            type="button"
            className="modal-scrim"
            aria-label="Закрыть контакты"
            onClick={() => setDirectoryOpen(false)}
          />
          <section
            ref={directoryDialogRef}
            className="dialog-card directory-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="directory-title"
            tabIndex={-1}
          >
            <header>
              <span>
                <span className="dialog-icon">
                  <Users size={20} />
                </span>
                <span>
                  <strong id="directory-title">Контакты</strong>
                  <small>Сохранённые контакты и поиск людей</small>
                </span>
              </span>
              <IconButton
                label="Закрыть контакты"
                onClick={() => setDirectoryOpen(false)}
              >
                <X size={18} />
              </IconButton>
            </header>
            <div className="directory-search">
              <Search size={17} aria-hidden="true" />
              <input
                autoFocus
                value={directoryQuery}
                onChange={(event) => setDirectoryQuery(event.target.value.slice(0, 100))}
                placeholder="Имя или email"
                aria-label="Поиск контактов"
              />
              {directoryQuery && (
                <button
                  type="button"
                  aria-label="Очистить поиск контактов"
                  onClick={() => setDirectoryQuery("")}
                >
                  <X size={15} />
                </button>
              )}
            </div>
            <div className="directory-list" aria-live="polite">
              {directoryLoading ? (
                <div className="directory-state">
                  <Clock3 size={22} />
                  <strong>Загружаем контакты</strong>
                  <span>Обновляем список людей</span>
                </div>
              ) : directoryError ? (
                <div className="directory-state is-error" role="alert">
                  <ShieldCheck size={22} />
                  <strong>
                    {directoryRestricted
                      ? "Доступ к каталогу ограничен"
                      : "Каталог временно недоступен"}
                  </strong>
                  <span>{directoryError}</span>
                </div>
              ) : directoryUsers.length > 0 ? (
                directoryUsers.map((user) => (
                  <div className="directory-contact" key={user.id}>
                    <button
                      type="button"
                      className="directory-contact-main"
                      disabled={directoryActionUserId === user.id}
                      onClick={() => openContactProfile(user)}
                    >
                      <Avatar
                        initials={initialsFor(user.displayName)}
                        color={colorFor(user.id)}
                        size="medium"
                        src={user.avatarUrl}
                        presenceState={user.presenceState}
                        statusEmoji={user.statusEmoji}
                        accentColor={user.accentColor}
                        badge={user.profileBadge}
                      />
                      <span>
                        <strong>{user.displayName}</strong>
                        <small>
                          {user.jobTitle || user.email || "Профиль пользователя"}
                        </small>
                        {user.statusText && <em>{user.statusText}</em>}
                      </span>
                      <span className="directory-contact-action">
                        <Info size={17} />
                        Профиль
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`contact-toggle ${
                        contactIds.includes(user.id) || user.isContact ? "is-saved" : ""
                      }`}
                      disabled={directoryActionUserId === user.id}
                      onClick={() => void toggleContact(user)}
                      aria-label={
                        contactIds.includes(user.id) || user.isContact
                          ? `Удалить ${user.displayName} из контактов`
                          : `Добавить ${user.displayName} в контакты`
                      }
                      title={
                        contactIds.includes(user.id) || user.isContact
                          ? "Удалить из контактов"
                          : "Добавить в контакты"
                      }
                    >
                      {contactIds.includes(user.id) || user.isContact ? (
                        <Check size={17} />
                      ) : (
                        <UserPlus size={17} />
                      )}
                    </button>
                  </div>
                ))
              ) : (
                <div className="directory-state">
                  <Users size={24} />
                  <strong>{directoryQuery ? "Пользователи не найдены" : "Контактов пока нет"}</strong>
                  <span>
                    {directoryQuery
                      ? "Измените запрос"
                      : "Начните вводить имя или email, чтобы добавить человека"}
                  </span>
                </div>
              )}
            </div>
            <footer className="directory-footer">
              <span>Введите имя или email, чтобы найти любого пользователя</span>
            </footer>
          </section>
        </div>
      )}

      {contactProfileUser && (
        <ContactProfileDialog
          user={contactProfileUser}
          isContact={contactIds.includes(contactProfileUser.id)}
          busy={directoryActionUserId === contactProfileUser.id}
          actionError={directoryError}
          onClose={closeContactProfile}
          onToggleContact={() => void toggleContact(contactProfileUser)}
          onMessage={() => void openDirectConversation(contactProfileUser)}
        />
      )}

      {mediaPreview && (
        <div className="media-lightbox" role="dialog" aria-modal="true" aria-label={mediaPreview.name}>
          <button
            type="button"
            className="media-lightbox-scrim"
            aria-label="Закрыть фото"
            onClick={() => setMediaPreview(null)}
          />
          <section>
            <header>
              <strong>{mediaPreview.name}</strong>
              <span>
                <a href={mediaPreview.url} download target="_blank" rel="noreferrer">
                  <Download size={18} />
                  Скачать
                </a>
                <IconButton label="Закрыть фото" onClick={() => setMediaPreview(null)}>
                  <X size={19} />
                </IconButton>
              </span>
            </header>
            <div className="media-lightbox-stage">
              <Image
                src={mediaPreview.url}
                alt={mediaPreview.name}
                width={1800}
                height={1200}
                sizes="96vw"
                unoptimized
                priority
              />
            </div>
          </section>
        </div>
      )}

      {resourcePanel && (
        <div className="modal-layer">
          <button
            type="button"
            className="modal-scrim"
            aria-label="Закрыть материалы чата"
            onClick={() => setResourcePanel(null)}
          />
          <section
            ref={resourceDialogRef}
            className="dialog-card resource-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="resource-title"
            tabIndex={-1}
          >
            <header>
              <span>
                <span className="dialog-icon">
                  {resourcePanel === "files" ? (
                    <FileText size={20} />
                  ) : (
                    <Link2 size={20} />
                  )}
                </span>
                <span>
                  <strong id="resource-title">Материалы · {selected.title}</strong>
                  <small>Файлы, медиа и ссылки из истории</small>
                </span>
              </span>
              <IconButton
                label="Закрыть материалы"
                onClick={() => setResourcePanel(null)}
              >
                <X size={18} />
              </IconButton>
            </header>
            <nav className="resource-tabs" aria-label="Тип материалов">
              <button
                type="button"
                className={resourcePanel === "files" ? "is-active" : ""}
                onClick={() => setResourcePanel("files")}
              >
                <FileText size={16} />
                Файлы и медиа
                <b>{conversationMedia.length}</b>
              </button>
              <button
                type="button"
                className={resourcePanel === "links" ? "is-active" : ""}
                onClick={() => setResourcePanel("links")}
              >
                <Link2 size={16} />
                Ссылки
                <b>{conversationLinks.length}</b>
              </button>
            </nav>
            <div className="resource-list" aria-live="polite">
              {resourceLoading ? (
                <div className="directory-state">
                  <Clock3 size={22} />
                  <strong>Загружаем материалы</strong>
                  <span>Собираем данные из истории чата</span>
                </div>
              ) : resourceError ? (
                <div className="directory-state is-error" role="alert">
                  <ShieldCheck size={22} />
                  <strong>Материалы недоступны</strong>
                  <span>{resourceError}</span>
                </div>
              ) : resourcePanel === "files" ? (
                conversationMedia.length > 0 ? (
                  conversationMedia.map((resource) => (
                    <PrivateMedia key={resource.messageId} src={resource.url}>{url => (
                    <article className="resource-media-card">
                      <div className="resource-preview">
                        {resource.mimeType.startsWith("image/") ? (
                          <Image
                            src={url}
                            alt=""
                            width={160}
                            height={112}
                            unoptimized
                          />
                        ) : resource.mimeType.startsWith("video/") ? (
                          <video
                            controls
                            playsInline
                            preload="metadata"
                            src={url}
                            aria-label={`Видео ${resource.fileName}`}
                          />
                        ) : resource.mimeType.startsWith("audio/") ? (
                          <span>
                            <Mic size={24} />
                          </span>
                        ) : (
                          <span>
                            <FileText size={25} />
                          </span>
                        )}
                      </div>
                      <div className="resource-copy">
                        <strong>{resource.fileName}</strong>
                        <small>
                          {formatFileSize(resource.size)} · {resource.senderName} ·{" "}
                          {formatMessageTime(resource.messageCreatedAt)}
                        </small>
                        <span>{resource.messageBody}</span>
                        {resource.mimeType.startsWith("audio/") && (
                          <audio
                            controls
                            preload="metadata"
                            src={url}
                            aria-label={`Аудио ${resource.fileName}`}
                          />
                        )}
                      </div>
                      <a
                        href={url} download={readOnly ? resource.fileName : undefined}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Открыть ${resource.fileName}`}
                      >
                        {resource.purpose === "attachment" ? (
                          <Download size={17} />
                        ) : (
                          <ExternalLink size={17} />
                        )}
                      </a>
                    </article>
                    )}</PrivateMedia>
                  ))
                ) : (
                  <div className="directory-state">
                    <FileText size={24} />
                    <strong>Материалов пока нет</strong>
                    <span>Отправленные файлы и медиа появятся здесь</span>
                  </div>
                )
              ) : conversationLinks.length > 0 ? (
                conversationLinks.map((link) => (
                  <a
                    className="resource-link-card"
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    key={`${link.messageId}-${link.url}`}
                  >
                    <span className="resource-link-icon">
                      <Link2 size={19} />
                    </span>
                    <span>
                      <strong>{link.host}</strong>
                      <small>{link.url}</small>
                      <em>
                        {link.senderName} · {formatMessageTime(link.createdAt)}
                      </em>
                    </span>
                    <ExternalLink size={17} />
                  </a>
                ))
              ) : (
                <div className="directory-state">
                  <Link2 size={24} />
                  <strong>Ссылок пока нет</strong>
                  <span>Ссылки из сообщений появятся здесь автоматически</span>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {newChatOpen && (
        <div className={`modal-layer ${newChatStyles.root}`}>
          <button
            type="button"
            className="modal-scrim"
            aria-label="Закрыть создание чата"
            onClick={closeConversationDialog}
          />
          <section
            ref={newChatDialogRef}
            className="dialog-card new-chat-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="new-chat-title"
            tabIndex={-1}
          >
            <header className="new-chat-head">
              <div className="new-chat-heading">
                <span className="new-chat-head-icon" aria-hidden="true">
                  {memberTargetConversationId ? (
                    <UserPlus size={19} />
                  ) : (
                    <MessageCircleMore size={19} />
                  )}
                </span>
                <strong id="new-chat-title">
                  {memberTargetConversationId
                    ? "Добавить участников"
                    : "Новый чат"}
                </strong>
              </div>
              <IconButton
                label="Закрыть"
                onClick={closeConversationDialog}
              >
                <X size={18} />
              </IconButton>
            </header>
            <form onSubmit={createConversation}>
              {readOnly && !customer && !memberTargetConversationId && (
                <label className="new-chat-field-label">
                  <input type="checkbox" checked={clientChat} disabled={creatingChat || inviteEmails.length > 0}
                    onChange={event => setClientChat(event.target.checked)} /> Клиентский чат · CLIENT
                </label>
              )}
              {!memberTargetConversationId && (
                <label className="new-chat-title-field" htmlFor="new-chat-name">
                  <span className="new-chat-field-label">Название чата</span>
                  <span className="new-chat-input-shell">
                    <MessageCircleMore size={17} aria-hidden="true" />
                    <input
                      id="new-chat-name"
                      autoFocus
                      value={newChatTitle}
                      onChange={(event) =>
                        setNewChatTitle(event.target.value.slice(0, 120))
                      }
                      placeholder="Например, Дизайн проекта"
                      aria-describedby="new-chat-name-hint"
                    />
                  </span>
                  <small id="new-chat-name-hint">
                    {clientChat ? "Внешний чат · EXTERNAL. Клиенты входят по приглашению." : "Для личного диалога название можно не указывать"}
                  </small>
                </label>
              )}
              <section
                className="new-chat-members"
                aria-labelledby="new-chat-members-title"
              >
                <div className="member-search-heading">
                  <span>
                    <UserPlus size={16} />
                    <strong id="new-chat-members-title">
                      {memberTargetConversationId ? "Кого добавить" : "Участники"}
                    </strong>
                  </span>
                  <small>
                    {selectedNewChatUsers.length + inviteEmails.length > 0
                      ? `${selectedNewChatUsers.length + inviteEmails.length} выбрано`
                      : "Необязательно"}
                  </small>
                </div>
                {(selectedNewChatUsers.length > 0 ||
                  inviteEmails.length > 0) && (
                  <div className="selected-member-chips">
                    {selectedNewChatUsers.map((user) => (
                      <button
                        type="button"
                        key={user.id}
                        onClick={() => toggleNewChatUser(user)}
                        aria-label={`Удалить ${user.displayName}`}
                      >
                        <Avatar
                          initials={initialsFor(user.displayName)}
                          color={colorFor(user.id)}
                          size="small"
                          src={user.avatarUrl}
                          presenceState={user.presenceState}
                          statusEmoji={user.statusEmoji}
                          accentColor={user.accentColor}
                          badge={user.profileBadge}
                        />
                        <span>{user.displayName}</span>
                        <X size={13} />
                      </button>
                    ))}
                    {inviteEmails.map((email) => (
                      <button
                        type="button"
                        key={email}
                        onClick={() =>
                          setInviteEmails((current) =>
                            current.filter((value) => value !== email),
                          )
                        }
                        aria-label={`Удалить приглашение ${email}`}
                      >
                        <Mail size={14} />
                        <span>{email}</span>
                        <X size={13} />
                      </button>
                    ))}
                  </div>
                )}
                <label className="directory-search" htmlFor="new-chat-user-search">
                  <span className="new-chat-field-label">Поиск</span>
                  <span>
                    <Search size={16} />
                    <input
                      id="new-chat-user-search"
                      autoFocus={Boolean(memberTargetConversationId)}
                      value={newChatUserQuery}
                      onChange={(event) => {
                        const value = event.target.value.slice(0, 120);
                        setNewChatUserQuery(value.slice(0, readOnly ? 100 : 120));
                        if (value.trim().length < 2) {
                          setUserSearchResults([]);
                          setUserSearchLoading(false);
                          setNewChatSearchError(null);
                        }
                      }}
                      placeholder="Имя или email"
                      autoComplete="off"
                    />
                    {userSearchLoading && (
                      <i className="search-spinner" aria-label="Поиск" />
                    )}
                  </span>
                </label>
                {userSearchResults.length > 0 && (
                  <div
                    className="directory-results"
                    role="listbox"
                    aria-label="Результаты поиска пользователей"
                  >
                    {userSearchResults.map((user) => (
                      <button
                        type="button"
                        role="option"
                        aria-selected="false"
                        key={user.id}
                        onClick={() => toggleNewChatUser(user)}
                      >
                        <Avatar
                          initials={initialsFor(user.displayName)}
                          color={colorFor(user.id)}
                          size="small"
                          src={user.avatarUrl}
                          presenceState={user.presenceState}
                          statusEmoji={user.statusEmoji}
                          accentColor={user.accentColor}
                          badge={user.profileBadge}
                        />
                        <span>
                          <strong>{user.displayName}</strong>
                          <small>{user.email ?? user.role ?? "Участник"}</small>
                        </span>
                        <CirclePlus size={17} />
                      </button>
                    ))}
                  </div>
                )}
                {newChatUserQuery.trim().length >= 2 &&
                  !userSearchLoading &&
                  userSearchResults.length === 0 &&
                  !newChatSearchError && (
                    <span className="directory-empty">
                      Пользователь не найден.{canInvite && " Отправьте приглашение по email."}
                    </span>
                  )}
                {externalInvite && !featureFlags.external_guests && <p role="status">Приглашения клиентов отключены администратором</p>}
                {canInvite && <div className="invite-field">
                  <span className="new-chat-field-label" id="new-chat-invite-label">
                    {externalInvite ? "Пригласить клиента по email" : "Пригласить по email"}
                  </span>
                  <div
                    className="invite-entry"
                    role="group"
                    aria-labelledby="new-chat-invite-label"
                  >
                    <Mail size={16} aria-hidden="true" />
                    <input
                      type="email"
                      value={inviteEmail}
                      onChange={(event) => setInviteEmail(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          addInviteEmail();
                        }
                      }}
                      placeholder="name@example.com"
                      aria-label="Email для приглашения"
                      autoComplete="email"
                    />
                    <button
                      type="button"
                      onClick={addInviteEmail}
                      disabled={!inviteEmail.trim()}
                    >
                      Добавить
                    </button>
                  </div>
                </div>}
                {newChatSearchError && (
                  <span className="new-chat-error" role="alert">
                    {newChatSearchError}
                  </span>
                )}
              </section>
              {memberTargetConversationId && (
                <div className="dialog-security">
                  <LockKeyhole size={16} />
                  Новые участники сразу увидят этот чат
                </div>
              )}
              <button
                type="submit"
                className="primary-action"
                disabled={
                  creatingChat || (clientChat && !newChatTitle.trim()) ||
                  (memberTargetConversationId
                    ? selectedNewChatUsers.length === 0 &&
                      inviteEmails.length === 0
                    : !newChatTitle.trim() &&
                      !(
                        (selectedNewChatUsers.length === 1 &&
                          inviteEmails.length === 0) ||
                        (selectedNewChatUsers.length === 0 &&
                          inviteEmails.length === 1)
                      ))
                }
              >
                {creatingChat
                  ? "Создаём…"
                  : memberTargetConversationId
                    ? "Добавить участников"
                    : "Создать чат"}
              </button>
            </form>
          </section>
        </div>
      )}

      {createdInvitations.length > 0 && (
        <div className="modal-layer">
          <button
            type="button"
            className="modal-scrim"
            aria-label="Закрыть созданные приглашения"
            onClick={() => setCreatedInvitations([])}
          />
          <section
            ref={inviteResultDialogRef}
            className="dialog-card invite-result-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="invite-result-title"
            tabIndex={-1}
          >
            <header>
              <span>
                <small>Одноразовый доступ</small>
                <strong id="invite-result-title">Приглашения готовы</strong>
              </span>
              <IconButton
                label="Закрыть"
                onClick={() => setCreatedInvitations([])}
              >
                <X size={18} />
              </IconButton>
            </header>
            <p className="invite-result-lead">
              Скопируйте ссылки и отправьте их получателям. После закрытия они
              больше не показываются.
            </p>
            <div className="invite-result-list">
              {createdInvitations.map((invitation) => (
                <label key={invitation.email}>
                  <span>{invitation.email}{readOnly && invitation.role ? " · " + invitation.role : ""}</span>
                  <div>
                    <input
                      readOnly
                      value={invitation.inviteUrl}
                      aria-label={`Ссылка приглашения для ${invitation.email}`}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        void writeClipboardText(invitation.inviteUrl)
                          .then(() =>
                            showToast(`Ссылка для ${invitation.email} скопирована`),
                          )
                          .catch(() =>
                            showToast("Не удалось скопировать ссылку"),
                          );
                      }}
                    >
                      <Copy size={15} />
                      Копировать
                    </button>
                  </div>
                </label>
              ))}
            </div>
            <div className="invite-result-actions">
              <span>
                <ShieldCheck size={15} />
                Ссылки не попадают в список приглашений и журнал аудита
              </span>
              <button
                type="button"
                className="primary-action"
                onClick={() => {
                  const bundle = createdInvitations
                    .map(
                      (invitation) =>
                        `${invitation.email}: ${invitation.inviteUrl}`,
                    )
                    .join("\n");
                  void writeClipboardText(bundle)
                    .then(() => showToast("Все ссылки скопированы"))
                    .catch(() => showToast("Не удалось скопировать ссылки"));
                }}
              >
                <Copy size={16} />
                Копировать все
              </button>
            </div>
          </section>
        </div>
      )}

      {forwardingMessage && (
        <div className="modal-layer">
          <button
            type="button"
            className="modal-scrim"
            aria-label="Закрыть пересылку сообщения"
            onClick={() => setForwardingMessage(null)}
          />
          <section
            ref={messageActionDialogRef}
            className="dialog-card forward-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="forward-dialog-title"
            tabIndex={-1}
          >
            <header>
              <span>
                <small>Пересылка</small>
                <strong id="forward-dialog-title">Выберите чат</strong>
              </span>
              <IconButton
                label="Закрыть"
                onClick={() => setForwardingMessage(null)}
              >
                <X size={18} />
              </IconButton>
            </header>
            <blockquote>
              <strong>{forwardingMessage.author}</strong>
              <span>{forwardingMessage.text}</span>
            </blockquote>
            <div className="forward-chat-list">
              {conversationItems
                .filter(
                  (conversation) =>
                    conversation.id !== emptyWorkspaceConversation.id &&
                    !archivedIds.includes(conversation.id) &&
                    conversation.canPost !== false &&
                    conversation.contour === "internal" &&
                    (conversation.securityLevel ?? "standard") === "standard",
                )
                .map((conversation) => (
                  <button
                    type="button"
                    key={conversation.id}
                    disabled={messageActionPending}
                    onClick={() => void forwardMessageTo(conversation)}
                  >
                    <Avatar
                      initials={conversation.initials}
                      color={conversation.color}
                      size="small"
                      src={conversation.avatarUrl}
                      presenceState={conversation.presenceState}
                      statusEmoji={conversation.statusEmoji}
                      accentColor={conversation.accentColor}
                      badge={conversation.profileBadge}
                    />
                    <span>
                      <strong>{conversation.title}</strong>
                      <small>
                        {conversation.kind === "direct" ? "Личный диалог" : "Группа"}
                      </small>
                    </span>
                    <Forward size={17} />
                  </button>
                ))}
            </div>
          </section>
        </div>
      )}

      {reportingMessage && (
        <div className="modal-layer">
          <button
            type="button"
            className="modal-scrim"
            aria-label="Закрыть форму жалобы"
            onClick={() => setReportingMessage(null)}
          />
          <section
            ref={messageActionDialogRef}
            className="dialog-card report-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="report-dialog-title"
            tabIndex={-1}
          >
            <header>
              <span>
                <small>Модерация и DLP</small>
                <strong id="report-dialog-title">Пожаловаться на сообщение</strong>
              </span>
              <IconButton
                label="Закрыть"
                onClick={() => setReportingMessage(null)}
              >
                <X size={18} />
              </IconButton>
            </header>
            <form onSubmit={submitReport}>
              <p>
                Жалобу увидят только администраторы; действие фиксируется в
                журнале действий.
              </p>
              <fieldset>
                <legend>Причина</legend>
                {(
                  [
                    ["spam", "Спам или мошенничество"],
                    ["harassment", "Оскорбление или давление"],
                    ["sensitive", "Нежелательный контент"],
                    ["data_leak", "Риск утечки данных"],
                    ["other", "Другое"],
                  ] as Array<[ReportReason, string]>
                ).map(([value, label]) => (
                  <label key={value}>
                    <input
                      type="radio"
                      name="report-reason"
                      value={value}
                      checked={reportReason === value}
                      onChange={() => setReportReason(value)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
              <label>
                Комментарий
                <textarea
                  value={reportDetails}
                  onChange={(event) =>
                    setReportDetails(event.target.value.slice(0, 1000))
                  }
                  placeholder="Что необходимо проверить модератору?"
                  rows={3}
                />
              </label>
              <button
                type="submit"
                className="report-submit"
                disabled={messageActionPending}
              >
                <Flag size={17} />
                {messageActionPending ? "Отправляем…" : "Передать модераторам"}
              </button>
            </form>
          </section>
        </div>
      )}

      <ProfileSettingsDialog
        backendAdapter={backendAdapter}
        open={settingsOpen}
        profile={viewerProfile}
        authMethod={authMethod}
        onClose={closeSettings}
        onSaved={handleProfileSaved}
        onNameSaved={setProfileName}
        onAvatarSaved={setPreviewAvatar}
        onSignOut={onRequestSignOut}
      />

      {incomingCall && !callMode && (
        <aside
          className="incoming-call-card"
          role="dialog"
          aria-label="Входящий звонок"
          aria-live="assertive"
        >
          <span className="incoming-call-orb">
            {incomingCall.call.mode === "video" ? (
              <Video size={20} />
            ) : (
              <Phone size={20} />
            )}
          </span>
          <span>
            <small>
              Входящий{" "}
              {incomingCall.call.mode === "video"
                ? "видеозвонок"
                : "аудиозвонок"}
            </small>
            <strong>
              {incomingCall.participants.find(
                (participant) => participant.userId !== apiViewerId,
              )?.displayName ??
                incomingConversation?.title ??
                "Участник DChat"}
            </strong>
            <em>{incomingConversation?.title ?? "Рабочий диалог"}</em>
          </span>
          <div>
            <button
              type="button"
              className="decline"
              aria-label="Отклонить звонок"
              onClick={() => void declineIncomingCall(incomingCall)}
            >
              <PhoneOff size={18} />
            </button>
            <button
              type="button"
              className="accept"
              aria-label="Принять звонок"
              onClick={() => void acceptIncomingCall(incomingCall)}
            >
              {incomingCall.call.mode === "video" ? (
                <Video size={18} />
              ) : (
                <Phone size={18} />
              )}
            </button>
          </div>
        </aside>
      )}

      {callMode && (
        <div className="modal-layer call-layer">
          <button
            type="button"
            className="modal-scrim"
            aria-label="Закрыть медиа-комнату"
            onClick={() => endCall()}
          />
          <section
            ref={(node) => {
              callDialogRef.current = node;
              callCardRef.current = node;
            }}
            className={`call-card ${callFullscreen ? "is-fullscreen" : ""}`}
            role="dialog"
            aria-modal="true"
            aria-label={
              callMode === "video"
                ? "Видеозвонок DChat"
                : "Аудиозвонок DChat"
            }
            tabIndex={-1}
          >
            <div className="call-topbar">
              <span className="call-demo-label">
                <ShieldCheck size={13} />
                {callRelayAvailable ? "Медиарелей подключён" : "Прямое соединение"}
              </span>
              <div className="call-top-actions">
                <span
                  className={`call-quality quality-${callQuality.label}`}
                  title={`Задержка: ${
                    callQuality.latencyMs === null
                      ? "—"
                      : `${callQuality.latencyMs} мс`
                  }; потери: ${
                    callQuality.packetLoss === null
                      ? "—"
                      : `${callQuality.packetLoss}%`
                  }`}
                >
                  <Wifi size={14} />
                  {callQuality.label === "excellent"
                    ? "Отлично"
                    : callQuality.label === "good"
                      ? "Стабильно"
                      : callQuality.label === "unstable"
                        ? "Нестабильно"
                        : "Соединяем"}
                </span>
                <button
                  type="button"
                  className={callDevicePanelOpen ? "is-active" : ""}
                  onClick={() => setCallDevicePanelOpen((value) => !value)}
                  aria-label="Выбрать устройства"
                  aria-expanded={callDevicePanelOpen}
                >
                  <Settings2 size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => void toggleCallFullscreen()}
                  aria-label={
                    callFullscreen
                      ? "Выйти из полноэкранного режима"
                      : "На весь экран"
                  }
                >
                  <Expand size={16} />
                </button>
              </div>
            </div>
            {callMode === "video" ? (
              <div className="call-video-stage">
                <video
                  ref={callRemoteVideoRef}
                  autoPlay
                  playsInline
                  className="call-remote-video"
                  aria-label={`Видео ${
                    callRemoteParticipant?.displayName ?? selected.title
                  }`}
                />
                {!callConnected && (
                  <div className="call-remote-pending">
                    <Avatar
                      initials={initialsFor(
                        callRemoteParticipant?.displayName ?? selected.title,
                      )}
                      color={selected.color}
                      size="large"
                      src={selected.avatarUrl}
                      presenceState={selected.presenceState}
                      statusEmoji={selected.statusEmoji}
                      accentColor={selected.accentColor}
                      badge={selected.profileBadge}
                    />
                    <span>
                      {callRemoteParticipant?.state === "joined"
                        ? "Устанавливаем P2P-соединение…"
                        : "Ожидаем ответа…"}
                    </span>
                  </div>
                )}
                <div
                  className={`call-local-preview ${
                    viewerProfile?.settings.callMirrorVideo !== false &&
                    !callScreenSharing
                      ? "is-mirrored"
                      : ""
                  }`}
                >
                  <video
                    ref={callVideoRef}
                    autoPlay
                    muted
                    playsInline
                    aria-label="Ваш локальный видеопредпросмотр"
                  />
                  {callCameraOff && (
                    <span>
                      <VideoOff size={18} />
                    </span>
                  )}
                  <small>{callScreenSharing ? "Ваш экран" : "Вы"}</small>
                </div>
              </div>
            ) : (
              <>
                <div className="call-avatar-pulse">
                  <Avatar
                    initials={initialsFor(
                      callRemoteParticipant?.displayName ?? selected.title,
                    )}
                    color={selected.color}
                    size="large"
                    src={selected.avatarUrl}
                    presenceState={selected.presenceState}
                    statusEmoji={selected.statusEmoji}
                    accentColor={selected.accentColor}
                    badge={selected.profileBadge}
                  />
                </div>
                <audio
                  ref={callRemoteAudioRef}
                  autoPlay
                  aria-label={`Аудио ${
                    callRemoteParticipant?.displayName ?? selected.title
                  }`}
                />
              </>
            )}
            <strong>
              {callRemoteParticipant?.displayName ?? selected.title}
            </strong>
            <span className="call-state">
              {callStatus === "requesting"
                ? "Запрашиваем доступ к устройствам…"
                : callStatus === "error"
                  ? "Звонок не установлен"
                  : callConnected
                    ? `${
                        callMuted ? "Микрофон выключен" : "В звонке"
                      } · ${formatDuration(callSeconds)}`
                    : callSession
                      ? callRemoteParticipant?.state === "joined"
                        ? "Устанавливаем соединение…"
                        : "Вызываем участника…"
                      : "Локальные устройства готовы"}
            </span>
            {callStatus === "error" && (
              <div className="call-error" role="alert">
                <span>{callError}</span>
                <button
                  type="button"
                  onClick={() => {
                    const mode = callMode;
                    const pendingIncoming = incomingCall;
                    endCall(false);
                    window.setTimeout(() => {
                      if (pendingIncoming) {
                        void acceptIncomingCall(pendingIncoming);
                      } else {
                        void beginCall(mode);
                      }
                    }, 0);
                  }}
                >
                  Проверить снова
                </button>
              </div>
            )}
            <div className="call-controls">
              <button
                type="button"
                className={callMuted ? "is-off" : ""}
                onClick={toggleCallMuted}
                disabled={callStatus !== "ready"}
                aria-label={callMuted ? "Включить микрофон" : "Выключить микрофон"}
              >
                {callMuted ? <MicOff size={21} /> : <Mic size={21} />}
                <span>{callMuted ? "Включить" : "Микрофон"}</span>
              </button>
              {callMode === "video" && (
                <>
                  <button
                    type="button"
                    className={callCameraOff ? "is-off" : ""}
                    onClick={toggleCallCamera}
                    disabled={callStatus !== "ready" || callScreenSharing}
                    aria-label={
                      callCameraOff ? "Включить камеру" : "Выключить камеру"
                    }
                  >
                    {callCameraOff ? <VideoOff size={21} /> : <Video size={21} />}
                    <span>{callCameraOff ? "Включить" : "Камера"}</span>
                  </button>
                  <button
                    type="button"
                    className={callScreenSharing ? "is-active" : ""}
                    onClick={() => void toggleScreenShare()}
                    disabled={callStatus !== "ready"}
                    aria-label={
                      callScreenSharing
                        ? "Остановить демонстрацию экрана"
                        : "Показать экран"
                    }
                  >
                    <MonitorUp size={21} />
                    <span>{callScreenSharing ? "Остановить" : "Экран"}</span>
                  </button>
                </>
              )}
              <button
                type="button"
                className="hangup"
                onClick={() => endCall()}
                aria-label="Завершить звонок"
              >
                <PhoneOff size={22} />
                <span>Завершить</span>
              </button>
            </div>
            {callDevicePanelOpen && (
              <section
                className="call-device-panel"
                aria-label="Устройства звонка"
              >
                <label>
                  <span>
                    <Mic size={15} />
                    Микрофон
                  </span>
                  <select
                    value={selectedMicId}
                    onChange={(event) =>
                      void switchCallDevice("audioinput", event.target.value)
                    }
                    disabled={callStatus !== "ready"}
                  >
                    {mediaDevices
                      .filter((device) => device.kind === "audioinput")
                      .map((device, index) => (
                        <option key={device.deviceId} value={device.deviceId}>
                          {device.label || `Микрофон ${index + 1}`}
                        </option>
                      ))}
                  </select>
                </label>
                {callMode === "video" && (
                  <label>
                    <span>
                      <Video size={15} />
                      Камера
                    </span>
                    <select
                      value={selectedCameraId}
                      onChange={(event) =>
                        void switchCallDevice("videoinput", event.target.value)
                      }
                      disabled={callStatus !== "ready" || callScreenSharing}
                    >
                      {mediaDevices
                        .filter((device) => device.kind === "videoinput")
                        .map((device, index) => (
                          <option key={device.deviceId} value={device.deviceId}>
                            {device.label || `Камера ${index + 1}`}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
                <label>
                  <span>
                    <Volume2 size={15} />
                    Динамики
                  </span>
                  <select
                    value={selectedSpeakerId}
                    onChange={(event) =>
                      void switchCallDevice("audiooutput", event.target.value)
                    }
                  >
                    <option value="">Системное устройство</option>
                    {mediaDevices
                      .filter((device) => device.kind === "audiooutput")
                      .map((device, index) => (
                        <option key={device.deviceId} value={device.deviceId}>
                          {device.label || `Динамики ${index + 1}`}
                        </option>
                      ))}
                  </select>
                </label>
              </section>
            )}
          </section>
        </div>
      )}

      {messageMenu && activeMenuMessage && (
        <div
          ref={messageMenuRef}
          className="message-context-menu"
          role="menu"
          aria-label="Действия с сообщением"
          style={{ left: messageMenu.x, top: messageMenu.y }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setMessageMenu(null);
              return;
            }
            if (
              (event.ctrlKey || event.metaKey) &&
              event.key.toLocaleLowerCase("en") === "c"
            ) {
              event.preventDefault();
              void copyMessage(activeMenuMessage);
              return;
            }
            if (
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              event.key.toLocaleLowerCase("en") === "r"
            ) {
              event.preventDefault();
              chooseReply(activeMenuMessage);
              return;
            }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
              return;
            event.preventDefault();
            const buttons = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
            );
            if (buttons.length === 0) return;
            const currentIndex = buttons.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const nextIndex =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? buttons.length - 1
                  : event.key === "ArrowDown"
                    ? (currentIndex + 1) % buttons.length
                    : (currentIndex - 1 + buttons.length) % buttons.length;
            buttons[nextIndex]?.focus();
          }}
        >
          <button
            type="button"
            role="menuitem"
            disabled={!canCopyFromSelectedConversation}
            title={
              canCopyFromSelectedConversation
                ? undefined
                : "Копирование запрещено политикой этого чата"
            }
            onClick={() => void copyMessage(activeMenuMessage)}
          >
            <Copy size={17} />
            Копировать
            <kbd>Ctrl C</kbd>
          </button>
          {canManageSelectedPin && (
            <button
              type="button"
              role="menuitem"
              disabled={
                pinBusyConversationIds.includes(selected.id) ||
                activeMenuMessage.id.startsWith("local-") ||
                activeMenuMessage.status === "pending" ||
                activeMenuMessage.status === "failed" ||
                (activeMenuMessage.recordStatus !== undefined &&
                  activeMenuMessage.recordStatus !== "visible" &&
                  activeMenuMessage.recordStatus !== "edited")
              }
              onClick={() =>
                void updatePinnedMessage(
                  selectedPinnedMessage?.id === activeMenuMessage.id
                    ? null
                    : activeMenuMessage,
                )
              }
            >
              {selectedPinnedMessage?.id === activeMenuMessage.id ? (
                <PinOff size={17} />
              ) : (
                <Pin size={17} />
              )}
              {selectedPinnedMessage?.id === activeMenuMessage.id
                ? "Открепить"
                : "Закрепить тему"}
            </button>
          )}
          {(!readOnly || Boolean(backendAdapter.sendMessage)) && (
            <button
              type="button"
              role="menuitem"
              onClick={() => chooseReply(activeMenuMessage)}
            >
              <Reply size={17} />
              Ответить
              <kbd>R</kbd>
            </button>
          )}
          {(!readOnly || Boolean(backendAdapter.sendMessage)) && (
            <button
              type="button"
              role="menuitem"
              title={readOnly && featureFlags.message_forwarding === false ? "Пересылка отключена администратором" : undefined}
              disabled={
                selectedClient || (readOnly && featureFlags.message_forwarding === false) ||
                !canForwardFromSelectedConversation ||
                activeMenuMessage.id.startsWith("local-") ||
                activeMenuMessage.status === "pending" ||
                activeMenuMessage.status === "failed" ||
                (readOnly &&
                  Boolean(
                    activeMenuMessage.sticker ||
                      (!backendAdapter.mediaRequest && (activeMenuMessage.media || activeMenuMessage.attachment)),
                  ))
              }
              onClick={() => beginForward(activeMenuMessage)}
            >
              <Forward size={17} />
              Переслать
            </button>
          )}
          {(!readOnly || Boolean(backendAdapter.reportMessage)) &&
            !activeMenuMessage.own && (
              <>
                <span className="menu-divider" />
                <button
                  type="button"
                  role="menuitem"
                  className="is-danger"
                  onClick={() => beginReport(activeMenuMessage)}
                >
                  <Flag size={17} />
                  Пожаловаться
                </button>
              </>
            )}
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          <Sparkles size={16} />
          {toast}
        </div>
      )}

      <nav className="mobile-nav" aria-label="Основная навигация">
        <button
          type="button"
          className={
            !directoryOpen && !callHistoryOpen && !callMode && !settingsOpen ? "active" : ""
          }
          onClick={() => {
            setCallHistoryOpen(false);
            setDirectoryOpen(false);
            setMobileView("list");
          }}
        >
          <MessageCircleMore size={20} />
          <span>Чаты</span>
        </button>
        {!customer && <button
          type="button"
          disabled={readOnly && !backendAdapter.getContacts}
          className={directoryOpen ? "active" : ""}
          onClick={openDirectory}
        >
          <Users size={20} />
          <span>Контакты</span>
        </button>}
        <button
          type="button"
          disabled={readOnly}
          className={callHistoryOpen ? "active" : ""}
          title="История входящих, исходящих и пропущенных звонков"
          onClick={() => {
            setCallHistoryOpen(true);
            setDirectoryOpen(false);
            setDetailsOpen(false);
            setMobileView("chat");
          }}
        >
          <Phone size={20} />
          <span>Звонки</span>
        </button>
        <button
          type="button"
          className={settingsOpen ? "active" : ""}
          onClick={() => setSettingsOpen(true)}
        >
          <CircleUserRound size={20} />
          <span>Профиль</span>
        </button>
      </nav>
    </main>
    </MediaContext.Provider>
  );
}
