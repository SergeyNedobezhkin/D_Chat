"use client";

import {
  Archive,
  ArrowLeft,
  Bell,
  BriefcaseBusiness,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CirclePlus,
  Clock3,
  FileText,
  Headphones,
  Info,
  Link2,
  LockKeyhole,
  MessageCircleMore,
  Mic,
  MicOff,
  MoreHorizontal,
  Paperclip,
  Phone,
  PhoneOff,
  Pin,
  Search,
  Send,
  ShieldCheck,
  SmilePlus,
  Sparkles,
  Star,
  Users,
  Video,
  VideoOff,
  Wifi,
  X,
} from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type Contour = "internal" | "external";
type ChatFilter = "all" | "unread" | "clients";

type Conversation = {
  id: string;
  title: string;
  initials: string;
  color: string;
  preview: string;
  time: string;
  unread: number;
  contour: Contour;
  kind: "group" | "direct" | "channel";
  source?: "demo" | "api";
  online?: boolean;
  muted?: boolean;
  verified?: boolean;
  securityLevel?: "standard" | "confidential" | "restricted";
  canPost?: boolean;
  crm?: { entityType: string; entityId: string } | null;
  members?: ApiConversationMember[];
};

type Message = {
  id: string;
  author: string;
  initials: string;
  color: string;
  text: string;
  time: string;
  own?: boolean;
  system?: boolean;
  attachment?: {
    name: string;
    meta: string;
    kind: "pdf" | "doc";
  };
  reactions?: Array<{ emoji: string; count: number; mine?: boolean }>;
  status?: "pending" | "sent" | "read" | "failed";
};

type ApiUser = {
  id: string;
  displayName: string;
};

type ApiMessage = {
  id: string;
  conversationId: string;
  kind: "text" | "system" | "file" | "voice";
  body: string;
  createdAt: string;
  sender: ApiUser;
  deliveryStatus: "sent" | "delivered" | "read";
  reactions?: Array<{ emoji: string; count: number; mine: boolean }>;
};

type ApiConversationMember = ApiUser & {
  conversationRole: "owner" | "admin" | "member" | "guest";
  canPost: boolean;
};

type ApiConversation = {
  id: string;
  kind: "direct" | "group" | "channel" | "customer";
  title: string;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unreadCount: number;
  securityLevel: "standard" | "confidential" | "restricted";
  canPost: boolean;
  crm: { entityType: string; entityId: string } | null;
  members: ApiConversationMember[];
};

type ApiWorkspace = {
  viewer: ApiUser;
  conversations: ApiConversation[];
  messagesByConversation: Record<string, ApiMessage[]>;
  cursor?: string | null;
  conversationPage?: {
    limit: number;
    hasMore: boolean;
    previewMessageLimit: number;
    memberPreviewLimit: number;
    previewedConversationIds: string[];
  };
};

const emptyWorkspaceConversation: Conversation = {
  id: "empty-workspace",
  title: "Рабочее пространство готово",
  initials: "D",
  color: "blue",
  preview: "Создайте первый защищённый чат",
  time: "",
  unread: 0,
  contour: "internal",
  kind: "group",
  source: "api",
  securityLevel: "standard",
  canPost: false,
  members: [],
};

const demoConversations: Conversation[] = [
  {
    id: "north",
    title: "Проект Север",
    initials: "ПС",
    color: "violet",
    preview: "Мария: Подтверждаем встречу на 15:30",
    time: "12:44",
    unread: 3,
    contour: "external",
    kind: "group",
    verified: true,
  },
  {
    id: "product",
    title: "Команда продукта",
    initials: "КП",
    color: "mint",
    preview: "Илья: Макеты готовы к просмотру",
    time: "11:58",
    unread: 0,
    contour: "internal",
    kind: "group",
  },
  {
    id: "anna",
    title: "Анна Крылова",
    initials: "АК",
    color: "rose",
    preview: "Давайте синхронизируемся после обеда",
    time: "10:21",
    unread: 1,
    contour: "internal",
    kind: "direct",
    online: true,
  },
  {
    id: "crm",
    title: "Внедрение CRM",
    initials: "CR",
    color: "blue",
    preview: "Webhook успешно принят",
    time: "вчера",
    unread: 0,
    contour: "internal",
    kind: "channel",
    muted: true,
  },
  {
    id: "sales",
    title: "Отдел продаж",
    initials: "ОП",
    color: "amber",
    preview: "Никита: План на неделю закреплён",
    time: "вчера",
    unread: 0,
    contour: "internal",
    kind: "group",
  },
  {
    id: "security",
    title: "Служба безопасности",
    initials: "СБ",
    color: "slate",
    preview: "Обновлена политика доступа",
    time: "пн",
    unread: 0,
    contour: "internal",
    kind: "channel",
  },
];

const northMessages: Message[] = [
  {
    id: "m1",
    author: "D_Chat",
    initials: "D",
    color: "system",
    text: "Гостевой доступ Марии Волковой подтверждён. Сессия защищена и будет автоматически отозвана через 7 дней.",
    time: "09:14",
    system: true,
  },
  {
    id: "m2",
    author: "Мария Волкова",
    initials: "МВ",
    color: "rose",
    text: "Доброе утро! Отправляю финальную версию требований. Добавили два сценария для региональных менеджеров.",
    time: "09:18",
    attachment: {
      name: "Требования_DChat_v4.pdf",
      meta: "2,4 МБ · проверено",
      kind: "pdf",
    },
    reactions: [{ emoji: "👍", count: 2 }],
  },
  {
    id: "m3",
    author: "Артём Петров",
    initials: "АП",
    color: "blue",
    text: "Принял, спасибо. Команда сегодня проверит новые сценарии. Все замечания привяжем к сделке, чтобы ничего не потерялось.",
    time: "09:24",
    own: true,
    status: "read",
    reactions: [{ emoji: "👌", count: 1 }],
  },
  {
    id: "m4",
    author: "Илья Соколов",
    initials: "ИС",
    color: "mint",
    text: "Посмотрел документ. По первому сценарию вопросов нет, по второму предлагаю коротко пройтись на встрече.",
    time: "11:42",
    reactions: [{ emoji: "💡", count: 3, mine: true }],
  },
  {
    id: "m5",
    author: "Мария Волкова",
    initials: "МВ",
    color: "rose",
    text: "Отлично. Подтверждаем встречу сегодня на 15:30. Со стороны заказчика будем я и Алексей.",
    time: "12:44",
    reactions: [
      { emoji: "👍", count: 3 },
      { emoji: "📅", count: 2 },
    ],
  },
];

const fallbackMessages: Record<string, Message[]> = {
  product: [
    {
      id: "p1",
      author: "Илья Соколов",
      initials: "ИС",
      color: "mint",
      text: "Макеты основного чата готовы к просмотру. Добавил состояния для внешнего контура и offline-режима.",
      time: "11:58",
      reactions: [{ emoji: "🔥", count: 4 }],
    },
  ],
  anna: [
    {
      id: "a1",
      author: "Анна Крылова",
      initials: "АК",
      color: "rose",
      text: "Давайте синхронизируемся после обеда. Хочу сверить роли для гостевого доступа.",
      time: "10:21",
    },
  ],
  crm: [
    {
      id: "c1",
      author: "CRM Connector",
      initials: "CR",
      color: "blue",
      text: "Webhook message.created успешно принят. Событие сохранено в outbox и ожидает доставки.",
      time: "вчера",
      system: true,
    },
  ],
};

const contourLabel: Record<Contour, string> = {
  internal: "Внутренний контур",
  external: "Внешний контур",
};

const conversationRoleLabel: Record<
  ApiConversationMember["conversationRole"],
  string
> = {
  owner: "Владелец",
  admin: "Администратор",
  member: "Участник",
  guest: "Гость",
};

const avatarColors = ["blue", "mint", "rose", "violet", "amber", "slate"];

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

function mapApiMessage(message: ApiMessage, viewerId: string): Message {
  return {
    id: message.id,
    author: message.sender.displayName,
    initials: initialsFor(message.sender.displayName),
    color: colorFor(message.sender.id),
    text: message.body,
    time: formatMessageTime(message.createdAt),
    own: message.sender.id === viewerId,
    system: message.kind === "system",
    status:
      message.sender.id === viewerId
        ? message.deliveryStatus === "read"
          ? "read"
          : "sent"
        : undefined,
    reactions: message.reactions,
  };
}

function mapApiConversation(conversation: ApiConversation): Conversation {
  return {
    id: conversation.id,
    title: conversation.title,
    initials: initialsFor(conversation.title),
    color: colorFor(conversation.id),
    preview: conversation.lastMessagePreview ?? "Защищённая переписка",
    time: formatMessageTime(conversation.lastMessageAt),
    unread: conversation.unreadCount,
    contour: conversation.kind === "customer" ? "external" : "internal",
    kind: conversation.kind === "customer" ? "group" : conversation.kind,
    source: "api",
    verified: conversation.kind === "customer",
    securityLevel: conversation.securityLevel,
    canPost: conversation.canPost,
    crm: conversation.crm,
    members: conversation.members,
  };
}

function IconButton({
  label,
  children,
  onClick,
  active = false,
  className = "",
}: {
  label: string;
  children: React.ReactNode;
  onClick?: () => void;
  active?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`icon-button ${active ? "is-active" : ""} ${className}`}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function Avatar({
  initials,
  color,
  size = "medium",
  online = false,
}: {
  initials: string;
  color: string;
  size?: "small" | "medium" | "large";
  online?: boolean;
}) {
  return (
    <span className={`avatar avatar-${color} avatar-${size}`}>
      {initials}
      {online && <span className="online-dot" aria-label="В сети" />}
    </span>
  );
}

export function DChatShell({
  currentUser,
}: {
  currentUser: { name: string; email: string };
}) {
  const [selectedId, setSelectedId] = useState("north");
  const [filter, setFilter] = useState<ChatFilter>("all");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [mobileView, setMobileView] = useState<"list" | "chat">("chat");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [online, setOnline] = useState(false);
  const [dataMode, setDataMode] = useState<"demo" | "api">("demo");
  const [workspaceLoading, setWorkspaceLoading] = useState(true);
  const [conversationItems, setConversationItems] =
    useState<Conversation[]>(demoConversations);
  const [toast, setToast] = useState<string | null>(null);
  const [messageSearchOpen, setMessageSearchOpen] = useState(false);
  const [messageQuery, setMessageQuery] = useState("");
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newChatTitle, setNewChatTitle] = useState("");
  const [newChatContour, setNewChatContour] = useState<Contour>("internal");
  const [creatingChat, setCreatingChat] = useState(false);
  const [reactionPickerFor, setReactionPickerFor] = useState<string | null>(
    null,
  );
  const [callMode, setCallMode] = useState<"audio" | "video" | null>(null);
  const [callMuted, setCallMuted] = useState(false);
  const [callCameraOff, setCallCameraOff] = useState(false);
  const [archivedIds, setArchivedIds] = useState<string[]>([]);
  const [voiceRecording, setVoiceRecording] = useState(false);
  const [apiViewerId, setApiViewerId] = useState<string | null>(null);
  const [loadedMessageChatIds, setLoadedMessageChatIds] = useState<string[]>([]);
  const [messageCursorsByChat, setMessageCursorsByChat] = useState<
    Record<string, string | null | undefined>
  >({});
  const [loadingMessageChatIds, setLoadingMessageChatIds] = useState<string[]>(
    [],
  );
  const [messagesByChat, setMessagesByChat] = useState<Record<string, Message[]>>(
    {
      north: northMessages,
      ...fallbackMessages,
    },
  );
  const searchRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messageEndRef = useRef<HTMLDivElement>(null);
  const newChatDialogRef = useRef<HTMLElement>(null);
  const callDialogRef = useRef<HTMLElement>(null);
  const pendingReactionKeysRef = useRef(new Set<string>());

  const selected =
    conversationItems.find(
      (conversation) => conversation.id === selectedId,
    ) ??
    conversationItems[0] ??
    emptyWorkspaceConversation;
  const messages = messagesByChat[selected.id] ?? [
    {
      id: `empty-${selected.id}`,
      author: "D_Chat",
      initials: "D",
      color: "system",
      text: "Это начало защищённой переписки. История доступна только участникам разговора.",
      time: "сейчас",
      system: true,
    },
  ];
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
  const selectedMembers =
    selected.members && selected.members.length > 0
      ? selected.members
      : [
          {
            id: "demo-owner",
            displayName: currentUser.name,
            conversationRole: "owner" as const,
            canPost: true,
          },
          {
            id: "demo-customer",
            displayName:
              selected.contour === "external" ? "Мария Волкова" : "Илья Соколов",
            conversationRole:
              selected.contour === "external"
                ? ("guest" as const)
                : ("member" as const),
            canPost: true,
          },
          {
            id: "demo-member",
            displayName: "Илья Соколов",
            conversationRole: "member" as const,
            canPost: true,
          },
        ];

  const visibleConversations = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase("ru");
    return conversationItems.filter((conversation) => {
      if (archivedIds.includes(conversation.id)) return false;
      const matchesFilter =
        filter === "all" ||
        (filter === "unread" && conversation.unread > 0) ||
        (filter === "clients" && conversation.contour === "external");
      const matchesQuery =
        !normalizedQuery ||
        `${conversation.title} ${conversation.preview}`
          .toLocaleLowerCase("ru")
          .includes(normalizedQuery);
      return matchesFilter && matchesQuery;
    });
  }, [archivedIds, conversationItems, filter, query]);

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (event.key === "Escape") {
        setNewChatOpen(false);
        setCallMode(null);
        setDetailsOpen(false);
        setMessageSearchOpen(false);
        setReactionPickerFor(null);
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
    if (!newChatOpen && !callMode) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const dialog = newChatOpen ? newChatDialogRef.current : callDialogRef.current;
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
  }, [callMode, newChatOpen]);

  useEffect(() => {
    const controller = new AbortController();

    const loadWorkspace = async () => {
      try {
        let response = await fetch("/api/bootstrap", {
          cache: "no-store",
          credentials: "same-origin",
          headers: { accept: "application/json" },
          signal: controller.signal,
        });
        if (response.status === 401 || response.status === 403) {
          response = await fetch("/api/demo/bootstrap", {
            method: "POST",
            cache: "no-store",
            credentials: "same-origin",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
            },
            body: "{}",
            signal: controller.signal,
          });
        }
        if (!response.ok) return;

        const workspace = (await response.json()) as ApiWorkspace;
        if (
          !workspace.viewer?.id ||
          !Array.isArray(workspace.conversations)
        ) {
          return;
        }

        const apiConversations = workspace.conversations.map(
          mapApiConversation,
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

        setConversationItems(apiConversations);
        setMessagesByChat(apiMessages);
        setApiViewerId(workspace.viewer.id);
        setLoadedMessageChatIds([]);
        setMessageCursorsByChat({});
        setSelectedId((current) =>
          apiConversations.some((conversation) => conversation.id === current)
            ? current
            : (apiConversations[0]?.id ?? ""),
        );
        setDataMode("api");
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          // The polished demo remains usable when the database is not
          // provisioned yet; no private response is persisted in the browser.
          setDataMode("demo");
        }
      } finally {
        setWorkspaceLoading(false);
      }
    };

    void loadWorkspace();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    messageEndRef.current?.scrollIntoView({ block: "nearest" });
  }, [messages.length, selectedId]);

  const chooseConversation = (conversationId: string) => {
    setSelectedId(conversationId);
    setMobileView("chat");
    setDetailsOpen(false);
    setMessageSearchOpen(false);
    setMessageQuery("");
    setReactionPickerFor(null);

    const conversation = conversationItems.find(
      (item) => item.id === conversationId,
    );
    if (!conversation || conversation.unread === 0) return;

    setConversationItems((current) =>
      current.map((item) =>
        item.id === conversationId ? { ...item, unread: 0 } : item,
      ),
    );
    if (dataMode !== "api" || conversation.source !== "api") return;

    const lastMessage = messagesByChat[conversationId]?.at(-1);
    if (!lastMessage || lastMessage.id.startsWith("local-")) return;
    void fetch(
      `/api/conversations/${encodeURIComponent(conversationId)}/read`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({ messageId: lastMessage.id }),
      },
    );
  };

  const showToast = (message: string) => setToast(message);

  const loadConversationMessagePage = useCallback(
    async (
      conversationId: string,
      cursor: string | null = null,
      prepend = false,
    ) => {
      if (!apiViewerId) return;
      setLoadingMessageChatIds((current) =>
        current.includes(conversationId)
          ? current
          : [...current, conversationId],
      );
      try {
        const cursorQuery = cursor
          ? `&cursor=${encodeURIComponent(cursor)}`
          : "";
        const response = await fetch(
          `/api/conversations/${encodeURIComponent(
            conversationId,
          )}/messages?limit=30${cursorQuery}`,
          {
            credentials: "same-origin",
            headers: { accept: "application/json" },
          },
        );
        if (!response.ok) {
          throw new Error(`Messages API returned ${response.status}`);
        }
        const payload = (await response.json()) as {
          messages: ApiMessage[];
          cursor: string | null;
        };
        const page = payload.messages.map((message) =>
          mapApiMessage(message, apiViewerId),
        );
        setMessagesByChat((current) => {
          const existing = current[conversationId] ?? [];
          const combined = prepend ? [...page, ...existing] : page;
          const deduplicated = Array.from(
            new Map(combined.map((message) => [message.id, message])).values(),
          );
          return { ...current, [conversationId]: deduplicated };
        });
        setMessageCursorsByChat((current) => ({
          ...current,
          [conversationId]: payload.cursor,
        }));
        setLoadedMessageChatIds((current) =>
          current.includes(conversationId)
            ? current
            : [...current, conversationId],
        );
      } catch {
        setToast("Не удалось загрузить историю переписки");
      } finally {
        setLoadingMessageChatIds((current) =>
          current.filter((id) => id !== conversationId),
        );
      }
    },
    [apiViewerId],
  );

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

  const updateLocalMessage = (
    conversationId: string,
    localId: string,
    update: (message: Message) => Message,
  ) => {
    setMessagesByChat((current) => ({
      ...current,
      [conversationId]: (current[conversationId] ?? []).map((message) =>
        message.id === localId ? update(message) : message,
      ),
    }));
  };

  const toggleReaction = (
    conversationId: string,
    messageId: string,
    emoji: string,
  ) => {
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

    void fetch(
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
        body: JSON.stringify({ emoji, clientNonce: crypto.randomUUID() }),
      },
    )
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
        showToast(`Реакция ${emoji} синхронизирована`);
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

  const createConversation = async (event: FormEvent) => {
    event.preventDefault();
    const title = newChatTitle.trim();
    if (!title || creatingChat) return;
    setCreatingChat(true);

    try {
      if (dataMode === "api") {
        const response = await fetch("/api/conversations", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            title,
            kind: newChatContour === "external" ? "customer" : "group",
            securityLevel:
              newChatContour === "external" ? "confidential" : "standard",
            clientNonce: crypto.randomUUID(),
          }),
        });
        if (!response.ok) {
          throw new Error(`Conversation API returned ${response.status}`);
        }
        const payload = (await response.json()) as {
          conversation: ApiConversation;
        };
        const conversation = mapApiConversation(payload.conversation);
        setConversationItems((current) => [conversation, ...current]);
        setMessagesByChat((current) => ({
          ...current,
          [conversation.id]: [],
        }));
        setSelectedId(conversation.id);
        setLoadedMessageChatIds((current) => [...current, conversation.id]);
        setMessageCursorsByChat((current) => ({
          ...current,
          [conversation.id]: null,
        }));
        setMobileView("chat");
        showToast("Защищённый чат создан и записан в аудит");
      } else {
        const conversationId = `demo-${crypto.randomUUID()}`;
        const conversation: Conversation = {
          id: conversationId,
          title,
          initials: initialsFor(title),
          color: colorFor(title),
          preview: "Новый защищённый диалог",
          time: "сейчас",
          unread: 0,
          contour: newChatContour,
          kind: "group",
          source: "demo",
          verified: newChatContour === "external",
          canPost: true,
          securityLevel:
            newChatContour === "external" ? "confidential" : "standard",
        };
        setConversationItems((current) => [conversation, ...current]);
        setMessagesByChat((current) => ({
          ...current,
          [conversationId]: [
            {
              id: `system-${conversationId}`,
              author: "D_Chat",
              initials: "D",
              color: "system",
              text:
                newChatContour === "external"
                  ? "Изолированный клиентский чат создан. Гостевой доступ контролируется владельцем."
                  : "Внутренний чат создан. Доступ ограничен участниками D Group.",
              time: "сейчас",
              system: true,
            },
          ],
        }));
        setSelectedId(conversationId);
        setMobileView("chat");
        showToast("Демо-чат создан");
      }

      setNewChatOpen(false);
      setNewChatTitle("");
    } catch {
      showToast("Не удалось создать чат");
    } finally {
      setCreatingChat(false);
    }
  };

  const toggleSelectedMuted = () => {
    setConversationItems((current) =>
      current.map((conversation) =>
        conversation.id === selected.id
          ? { ...conversation, muted: !conversation.muted }
          : conversation,
      ),
    );
    showToast(selected.muted ? "Уведомления включены" : "Чат без звука");
  };

  const archiveSelectedConversation = () => {
    const nextConversation = conversationItems.find(
      (conversation) =>
        conversation.id !== selected.id &&
        !archivedIds.includes(conversation.id),
    );
    setArchivedIds((current) => [...current, selected.id]);
    if (nextConversation) {
      setSelectedId(nextConversation.id);
    } else {
      setMobileView("list");
    }
    setDetailsOpen(false);
    showToast("Чат перемещён в архив");
  };

  const sendMessage = (event?: FormEvent, overrideText?: string) => {
    event?.preventDefault();
    const text = (overrideText ?? draft).trim();
    if (!text) return;

    const clientNonce = crypto.randomUUID();
    const localId = `local-${clientNonce}`;
    const conversationId = selected.id;
    const persistsToApi = dataMode === "api" && selected.source === "api";
    const newMessage: Message = {
      id: localId,
      author: currentUser.name,
      initials: currentUser.name
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0])
        .join("")
        .toLocaleUpperCase("ru"),
      color: "blue",
      text,
      time: new Intl.DateTimeFormat("ru", {
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date()),
      own: true,
      status: persistsToApi ? "pending" : "read",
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
              preview: text,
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
    setVoiceRecording(false);

    if (!persistsToApi) {
      showToast("Сообщение добавлено в демонстрационный диалог");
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

    void fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ text, clientNonce }),
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Message API returned ${response.status}`);
        }
        const payload = (await response.json()) as {
          message: ApiMessage;
          outboxEventId: string;
        };
        updateLocalMessage(conversationId, localId, () => ({
          ...mapApiMessage(payload.message, payload.message.sender.id),
          own: true,
        }));
        showToast("Сообщение сохранено и поставлено в CRM outbox");
      })
      .catch(() => {
        updateLocalMessage(conversationId, localId, (message) => ({
          ...message,
          status: "failed",
        }));
        showToast("Не удалось отправить — повторите после проверки соединения");
      });
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  };

  return (
    <main className="dchat-viewport">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />

      <section
        className={`messenger-shell view-${mobileView} ${
          detailsOpen ? "details-open" : ""
        }`}
        aria-label="Корпоративный мессенджер D_Chat"
      >
        <aside className="sidebar">
          <header className="brand-row">
            <div className="brand-lockup">
              <span className="brand-mark" aria-hidden="true">
                D
              </span>
              <span>
                <strong>D_Chat</strong>
                <small>secure workspace</small>
              </span>
            </div>
            <IconButton
              label="Новый чат"
              onClick={() => setNewChatOpen(true)}
            >
              <CirclePlus size={19} />
            </IconButton>
          </header>

          <button
            type="button"
            className="workspace-card"
            onClick={() => showToast("Рабочее пространство D Group")}
          >
            <Avatar initials="DG" color="blue" size="small" />
            <span className="workspace-copy">
              <strong>D Group</strong>
              <small>Корпоративный контур</small>
            </span>
            <ChevronDown size={16} aria-hidden="true" />
          </button>

          <div className="sidebar-search">
            <Search size={17} aria-hidden="true" />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Поиск по чатам"
              aria-label="Поиск по чатам"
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
                ["clients", "Клиенты"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={filter === value ? "active" : ""}
                onClick={() => setFilter(value)}
              >
                {label}
                {value === "unread" && unreadTotal > 0 && (
                  <span>{unreadTotal}</span>
                )}
              </button>
            ))}
          </nav>

          <div className="conversation-list">
            {visibleConversations.length > 0 ? (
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
                  />
                  <span className="conversation-content">
                    <span className="conversation-heading">
                      <strong>{conversation.title}</strong>
                      {conversation.verified && (
                        <ShieldCheck
                          className="verified-icon"
                          size={14}
                          aria-label="Проверенный клиент"
                        />
                      )}
                      <time>{conversation.time}</time>
                    </span>
                    <span className="conversation-preview">
                      <span>{conversation.preview}</span>
                      {conversation.muted && <Bell size={13} />}
                      {conversation.unread > 0 && (
                        <b>{conversation.unread}</b>
                      )}
                    </span>
                    {conversation.contour === "external" && (
                      <span className="contour-dot contour-external">
                        Клиентский контур
                      </span>
                    )}
                  </span>
                </button>
              ))
            ) : (
              <div className="empty-search">
                <Search size={24} />
                <strong>Ничего не найдено</strong>
                <span>Проверьте запрос или смените фильтр</span>
              </div>
            )}
          </div>

          <footer className="sync-status">
            <span className={online ? "is-online" : "is-offline"}>
              <Wifi size={14} />
              {workspaceLoading
                ? "Подключаем рабочее пространство…"
                : online
                ? dataMode === "api"
                    ? "D1 синхронизирован · demo live"
                    : "Защищённое соединение · preview"
                  : "Автономный режим"}
            </span>
            <button
              type="button"
              aria-label="Открыть меню профиля"
              onClick={() => showToast(currentUser.email)}
            >
              <Avatar
                initials={currentUser.name
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((part) => part[0])
                  .join("")}
                color="blue"
                size="small"
                online
              />
            </button>
          </footer>
        </aside>

        <section className="chat-stage">
          <header className="chat-header">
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
            />
            <button
              type="button"
              className="chat-identity"
              onClick={() => setDetailsOpen((value) => !value)}
            >
              <span>
                <strong>{selected.title}</strong>
                {selected.verified && (
                  <ShieldCheck size={14} aria-label="Проверенный клиент" />
                )}
              </span>
              <small>
                {selected.contour === "external"
                  ? "4 участника · заказчик"
                  : selected.online
                    ? "в сети"
                    : "корпоративная переписка"}
              </small>
            </button>

            <div className="header-security">
              <LockKeyhole size={13} />
              {selected.contour === "external"
                ? "Изолированный чат"
                : "D Group only"}
            </div>

            <div className="header-actions">
              <IconButton
                label="Начать видеозвонок"
                onClick={() => {
                  setCallMode("video");
                  setCallCameraOff(false);
                  setCallMuted(false);
                }}
              >
                <Video size={18} />
              </IconButton>
              <IconButton
                label="Начать аудиозвонок"
                onClick={() => {
                  setCallMode("audio");
                  setCallCameraOff(true);
                  setCallMuted(false);
                }}
              >
                <Phone size={18} />
              </IconButton>
              <IconButton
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
                label="Информация о чате"
                active={detailsOpen}
                onClick={() => setDetailsOpen((value) => !value)}
              >
                <Info size={18} />
              </IconButton>
            </div>
          </header>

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

          <button
            type="button"
            className="pinned-message"
            onClick={() => showToast("Закреплено Артёмом Петровым")}
          >
            <span className="pin-icon">
              <Pin size={15} />
            </span>
            <span>
              <strong>
                {selected.contour === "external"
                  ? "CRM-контекст и гостевой доступ активны"
                  : "История хранится в корпоративном контуре"}
              </strong>
              <small>
                {selected.contour === "external"
                  ? "Все новые сообщения фиксируются в журнале сделки"
                  : "Доступ имеют только участники D Group"}
              </small>
            </span>
            <ChevronRight size={17} />
          </button>

          <div className="message-scroll">
            <div className="classification-watermark" aria-hidden="true">
              <span>
                D_CHAT ·{" "}
                {selected.contour === "external" ? "CLIENT" : "INTERNAL"}
              </span>
              <span>{currentUser.name}</span>
            </div>

            {selected.id === emptyWorkspaceConversation.id ? (
              <div className="empty-workspace-card">
                <span className="brand-mark" aria-hidden="true">
                  D
                </span>
                <strong>Начните с первого защищённого чата</strong>
                <small>
                  Выберите внутренний или клиентский контур — RBAC, аудит и
                  CRM-события подключатся автоматически.
                </small>
                <button
                  type="button"
                  className="primary-action"
                  onClick={() => setNewChatOpen(true)}
                >
                  <CirclePlus size={18} />
                  Создать чат
                </button>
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

            <div className="day-divider">
              <span>Сегодня</span>
            </div>

            <div className="message-stack">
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
                  >
                    {!message.own && (
                      <Avatar
                        initials={message.initials}
                        color={message.color}
                        size="small"
                      />
                    )}
                    <div className="message-cluster">
                      <div className="message-bubble">
                        {!message.own && (
                          <strong className={`author author-${message.color}`}>
                            {message.author}
                          </strong>
                        )}
                        <p>{message.text}</p>

                        {message.attachment && (
                          <button
                            type="button"
                            className="attachment-card"
                            onClick={() =>
                              showToast(
                                "Файл проверен антивирусом. Скачивание ограничено политикой роли.",
                              )
                            }
                          >
                            <span>
                              <FileText size={20} />
                            </span>
                            <span>
                              <strong>{message.attachment.name}</strong>
                              <small>{message.attachment.meta}</small>
                            </span>
                            <ChevronRight size={16} />
                          </button>
                        )}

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
                          <button
                            type="button"
                            className="add-reaction"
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
                      <strong>Защищённый чат создан</strong>
                      <span>Отправьте первое сообщение участникам</span>
                    </>
                  )}
                </div>
              )}
              <div ref={messageEndRef} />
            </div>
          </div>

          <form className="composer-wrap" onSubmit={sendMessage}>
            <input
              ref={fileInputRef}
              className="visually-hidden"
              type="file"
              accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                const sizeMb = Math.max(file.size / 1024 / 1024, 0.01).toFixed(1);
                setDraft(`📎 ${file.name} · ${sizeMb} МБ`);
                showToast("Файл выбран и готов к защищённой отправке");
                event.target.value = "";
              }}
            />
            <div className="composer">
              <IconButton
                label="Прикрепить файл"
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip size={20} />
              </IconButton>
              <textarea
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value.slice(0, 4000));
                  event.currentTarget.style.height = "auto";
                  event.currentTarget.style.height = `${Math.min(
                    event.currentTarget.scrollHeight,
                    144,
                  )}px`;
                }}
                onKeyDown={handleComposerKeyDown}
                placeholder={
                  selected.canPost === false
                    ? "Отправка сообщений отключена"
                    : "Напишите сообщение"
                }
                aria-label="Текст сообщения"
                rows={1}
                disabled={selected.canPost === false}
              />
              <IconButton
                label="Добавить эмодзи"
                onClick={() => setDraft((value) => `${value} 👍`)}
              >
                <SmilePlus size={20} />
              </IconButton>
              {draft.trim() ? (
                <button
                  type="submit"
                  className="send-button"
                  aria-label="Отправить сообщение"
                >
                  <Send size={19} />
                </button>
              ) : (
                <IconButton
                  label={
                    voiceRecording
                      ? "Завершить и отправить запись"
                      : "Записать голосовое сообщение"
                  }
                  active={voiceRecording}
                  onClick={() => {
                    if (voiceRecording) {
                      sendMessage(undefined, "🎙 Голосовое сообщение · 0:08");
                    } else {
                      setVoiceRecording(true);
                      showToast("Запись голосового сообщения началась");
                    }
                  }}
                >
                  {voiceRecording ? <MicOff size={20} /> : <Mic size={20} />}
                </IconButton>
              )}
            </div>
            {voiceRecording && (
              <span className="recording-status">
                <i />
                Запись 00:08 · нажмите ещё раз для отправки
              </span>
            )}
            <span className="composer-note">
              <LockKeyhole size={12} />
              TLS 1.3 · данные защищены политикой D Group
            </span>
          </form>
        </section>

        <aside className="context-panel">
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
            <IconButton
              label="Меню контекста"
              onClick={() => showToast("Действия с контекстом")}
            >
              <MoreHorizontal size={18} />
            </IconButton>
          </header>

          <div className="context-hero">
            <Avatar
              initials={selected.initials}
              color={selected.color}
              size="large"
              online={selected.online}
            />
            <strong>{selected.title}</strong>
            <span>
              {selected.contour === "external"
                ? `Клиентский чат · ${selectedMembers.length} участника`
                : `${contourLabel.internal} · ${selectedMembers.length} участника`}
            </span>
            <div>
              <button
                type="button"
                className={selected.muted ? "is-active" : ""}
                onClick={toggleSelectedMuted}
              >
                <Bell size={17} />
                <small>{selected.muted ? "Без звука" : "Уведомления"}</small>
              </button>
              <button
                type="button"
                onClick={() => showToast("Поиск по вложениям")}
              >
                <Search size={17} />
                <small>Поиск</small>
              </button>
              <button
                type="button"
                onClick={archiveSelectedConversation}
              >
                <Archive size={17} />
                <small>Архив</small>
              </button>
            </div>
          </div>

          <section className="deal-card">
            <div className="section-title">
              <span>
                <BriefcaseBusiness size={16} />
                {selected.contour === "external"
                  ? "Сделка в CRM"
                  : "Контекст проекта"}
              </span>
              <button
                type="button"
                onClick={() =>
                  showToast(
                    selected.crm
                      ? `${selected.crm.entityType}: ${selected.crm.entityId}`
                      : "Демо-карточка проекта открыта",
                  )
                }
              >
                Открыть
              </button>
            </div>
            <strong>
              {selected.contour === "external"
                ? "Внедрение корпоративного портала"
                : selected.title}
            </strong>
            <span className="deal-number">
              {selected.crm
                ? `${selected.crm.entityType} · ${selected.crm.entityId}`
                : selected.contour === "external"
                  ? "D-2408 · 4 800 000 ₽"
                  : "D Group · внутренний проект"}
            </span>
            <div className="deal-progress">
              <span style={{ width: "68%" }} />
            </div>
            <div className="deal-meta">
              <span>
                <small>Этап</small>
                <strong>Согласование</strong>
              </span>
              <span>
                <small>Ответственный</small>
                <strong>Артём Петров</strong>
              </span>
            </div>
          </section>

          <section className="context-section">
            <div className="section-title">
              <span>
                <Users size={16} />
                Участники
              </span>
              <button
                type="button"
                aria-label="Добавить участника"
                onClick={() =>
                  showToast("Новый доступ потребует подтверждения владельца")
                }
              >
                <CirclePlus size={16} />
              </button>
            </div>
            <div className="member-list">
              {[
                ...selectedMembers.map((member) => ({
                  initials: initialsFor(member.displayName),
                  name: member.displayName,
                  role:
                    member.conversationRole === "guest" &&
                    selected.contour === "external"
                      ? "Заказчик"
                      : conversationRoleLabel[member.conversationRole],
                  color: colorFor(member.id),
                })),
              ].map(({ initials, name, role, color }) => (
                <button
                  type="button"
                  key={name}
                  onClick={() => showToast(`${name} · ${role}`)}
                >
                  <Avatar initials={initials} color={color} size="small" />
                  <span>
                    <strong>{name}</strong>
                    <small>{role}</small>
                  </span>
                  <ChevronRight size={15} />
                </button>
              ))}
            </div>
          </section>

          <section className="context-section context-links">
            <button
              type="button"
              onClick={() => showToast("3 общих файла")}
            >
              <span className="context-icon violet">
                <FileText size={17} />
              </span>
              <span>
                <strong>Файлы и медиа</strong>
                <small>3 файла</small>
              </span>
              <ChevronRight size={16} />
            </button>
            <button
              type="button"
              onClick={() => showToast("1 защищённая ссылка")}
            >
              <span className="context-icon mint">
                <Link2 size={17} />
              </span>
              <span>
                <strong>Ссылки</strong>
                <small>1 ссылка</small>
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
                {selected.contour === "external"
                  ? "Гостевой доступ ограничен сроком и журналируется"
                  : `Уровень: ${selected.securityLevel ?? "standard"} · аудит включён`}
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

      {newChatOpen && (
        <div className="modal-layer">
          <button
            type="button"
            className="modal-scrim"
            aria-label="Закрыть создание чата"
            onClick={() => setNewChatOpen(false)}
          />
          <section
            ref={newChatDialogRef}
            className="dialog-card new-chat-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="new-chat-title"
            tabIndex={-1}
          >
            <header>
              <span>
                <small>Новый разговор</small>
                <strong id="new-chat-title">Создать защищённый чат</strong>
              </span>
              <IconButton
                label="Закрыть"
                onClick={() => setNewChatOpen(false)}
              >
                <X size={18} />
              </IconButton>
            </header>
            <form onSubmit={createConversation}>
              <label>
                Название
                <input
                  autoFocus
                  value={newChatTitle}
                  onChange={(event) =>
                    setNewChatTitle(event.target.value.slice(0, 120))
                  }
                  placeholder="Например, Запуск мобильного приложения"
                  required
                />
              </label>
              <fieldset>
                <legend>Контур общения</legend>
                <button
                  type="button"
                  className={newChatContour === "internal" ? "selected" : ""}
                  onClick={() => setNewChatContour("internal")}
                >
                  <ShieldCheck size={20} />
                  <span>
                    <strong>Внутренний</strong>
                    <small>Только сотрудники D Group</small>
                  </span>
                </button>
                <button
                  type="button"
                  className={newChatContour === "external" ? "selected" : ""}
                  onClick={() => setNewChatContour("external")}
                >
                  <BriefcaseBusiness size={20} />
                  <span>
                    <strong>Клиентский</strong>
                    <small>Изолированный гостевой доступ</small>
                  </span>
                </button>
              </fieldset>
              <div className="dialog-security">
                <LockKeyhole size={16} />
                RBAC, аудит и CRM-события включаются автоматически
              </div>
              <button
                type="submit"
                className="primary-action"
                disabled={!newChatTitle.trim() || creatingChat}
              >
                {creatingChat ? "Создаём…" : "Создать чат"}
              </button>
            </form>
          </section>
        </div>
      )}

      {callMode && (
        <div className="modal-layer call-layer">
          <button
            type="button"
            className="modal-scrim"
            aria-label="Завершить демо-вызов"
            onClick={() => setCallMode(null)}
          />
          <section
            ref={callDialogRef}
            className="call-card"
            role="dialog"
            aria-modal="true"
            aria-label={`Демонстрация ${
              callMode === "video" ? "видеозвонка" : "аудиозвонка"
            }`}
            tabIndex={-1}
          >
            <span className="call-demo-label">Защищённый демо-вызов</span>
            <div className="call-avatar-pulse">
              <Avatar
                initials={selected.initials}
                color={selected.color}
                size="large"
              />
            </div>
            <strong>{selected.title}</strong>
            <span className="call-state">
              Соединение установлено · TLS 1.3 · 00:12
            </span>
            <div className="call-controls">
              <button
                type="button"
                className={callMuted ? "is-off" : ""}
                onClick={() => setCallMuted((value) => !value)}
                aria-label={callMuted ? "Включить микрофон" : "Выключить микрофон"}
              >
                {callMuted ? <MicOff size={21} /> : <Mic size={21} />}
                <span>{callMuted ? "Включить" : "Микрофон"}</span>
              </button>
              {callMode === "video" && (
                <button
                  type="button"
                  className={callCameraOff ? "is-off" : ""}
                  onClick={() => setCallCameraOff((value) => !value)}
                  aria-label={
                    callCameraOff ? "Включить камеру" : "Выключить камеру"
                  }
                >
                  {callCameraOff ? <VideoOff size={21} /> : <Video size={21} />}
                  <span>{callCameraOff ? "Включить" : "Камера"}</span>
                </button>
              )}
              <button
                type="button"
                className="hangup"
                onClick={() => setCallMode(null)}
                aria-label="Завершить звонок"
              >
                <PhoneOff size={22} />
                <span>Завершить</span>
              </button>
            </div>
            <small>
              Интерфейс демонстрирует звонок; медиасервер WebRTC подключается
              отдельным production-контуром.
            </small>
          </section>
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          <Sparkles size={16} />
          {toast}
        </div>
      )}

      <nav className="mobile-nav" aria-label="Основная навигация">
        <button type="button" className="active">
          <MessageCircleMore size={20} />
          <span>Чаты</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setMobileView("chat");
            setDetailsOpen(true);
          }}
        >
          <Users size={20} />
          <span>Контакты</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setCallMode("audio");
            setCallMuted(false);
            setCallCameraOff(true);
          }}
        >
          <Headphones size={20} />
          <span>Звонки</span>
        </button>
        <button
          type="button"
          onClick={() => showToast("Настройки рабочего пространства открыты")}
        >
          <Star size={20} />
          <span>Ещё</span>
        </button>
      </nav>
    </main>
  );
}
