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
  MoreHorizontal,
  Paperclip,
  Phone,
  Pin,
  Search,
  Send,
  ShieldCheck,
  SmilePlus,
  Sparkles,
  Star,
  Users,
  Video,
  Wifi,
  X,
} from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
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
};

type ApiConversation = {
  id: string;
  kind: "direct" | "group" | "channel" | "customer";
  title: string;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unreadCount: number;
};

type ApiWorkspace = {
  viewer: ApiUser;
  conversations: ApiConversation[];
  messagesByConversation: Record<string, ApiMessage[]>;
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
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );
  const [dataMode, setDataMode] = useState<"demo" | "api">("demo");
  const [conversationItems, setConversationItems] =
    useState<Conversation[]>(demoConversations);
  const [toast, setToast] = useState<string | null>(null);
  const [messagesByChat, setMessagesByChat] = useState<Record<string, Message[]>>(
    {
      north: northMessages,
      ...fallbackMessages,
    },
  );
  const searchRef = useRef<HTMLInputElement>(null);
  const messageEndRef = useRef<HTMLDivElement>(null);

  const selected =
    conversationItems.find(
      (conversation) => conversation.id === selectedId,
    ) ??
    conversationItems[0] ??
    demoConversations[0]!;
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

  const visibleConversations = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase("ru");
    return conversationItems.filter((conversation) => {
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
  }, [conversationItems, filter, query]);

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("keydown", handleShortcut);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("keydown", handleShortcut);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    const loadWorkspace = async () => {
      try {
        const response = await fetch("/api/bootstrap", {
          cache: "no-store",
          credentials: "same-origin",
          headers: { accept: "application/json" },
          signal: controller.signal,
        });
        if (!response.ok) return;

        const workspace = (await response.json()) as ApiWorkspace;
        if (
          !workspace.viewer?.id ||
          !Array.isArray(workspace.conversations) ||
          workspace.conversations.length === 0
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
        setSelectedId((current) =>
          apiConversations.some((conversation) => conversation.id === current)
            ? current
            : apiConversations[0]!.id,
        );
        setDataMode("api");
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          // The polished demo remains usable when the database is not
          // provisioned yet; no private response is persisted in the browser.
          setDataMode("demo");
        }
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
  };

  const showToast = (message: string) => setToast(message);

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

  const sendMessage = (event?: FormEvent) => {
    event?.preventDefault();
    const text = draft.trim();
    if (!text) return;

    const clientNonce = crypto.randomUUID();
    const localId = `local-${clientNonce}`;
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
      [selected.id]: [...messages, newMessage],
    }));
    setDraft("");

    if (!persistsToApi) {
      showToast("Сообщение добавлено в демонстрационный диалог");
      return;
    }
    if (!online) {
      updateLocalMessage(selected.id, localId, (message) => ({
        ...message,
        status: "failed",
      }));
      showToast("Нет сети — сообщение не было отправлено");
      return;
    }

    void fetch(`/api/conversations/${encodeURIComponent(selected.id)}/messages`, {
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
        updateLocalMessage(selected.id, localId, () => ({
          ...mapApiMessage(payload.message, payload.message.sender.id),
          own: true,
        }));
        showToast("Сообщение сохранено и поставлено в CRM outbox");
      })
      .catch(() => {
        updateLocalMessage(selected.id, localId, (message) => ({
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
              onClick={() => showToast("Создание чата будет доступно в следующем срезе")}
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
                {value === "unread" && <span>4</span>}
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
                    <span
                      className={`contour-dot contour-${conversation.contour}`}
                    >
                      {contourLabel[conversation.contour]}
                    </span>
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
              {online
                ? dataMode === "api"
                  ? "Данные синхронизированы"
                  : "Защищённое соединение · demo"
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
                onClick={() => showToast("Видеозвонки — этап 2")}
              >
                <Video size={18} />
              </IconButton>
              <IconButton
                label="Начать аудиозвонок"
                onClick={() => showToast("Аудиозвонки — этап 2")}
              >
                <Phone size={18} />
              </IconButton>
              <IconButton
                label="Поиск в переписке"
                onClick={() => showToast("Поиск по сообщениям активирован")}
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

          <button
            type="button"
            className="pinned-message"
            onClick={() => showToast("Закреплено Артёмом Петровым")}
          >
            <span className="pin-icon">
              <Pin size={15} />
            </span>
            <span>
              <strong>Встреча сегодня в 15:30</strong>
              <small>Ссылка на видеокомнату появится за 10 минут</small>
            </span>
            <ChevronRight size={17} />
          </button>

          <div className="message-scroll">
            <div className="classification-watermark" aria-hidden="true">
              <span>D_CHAT · INTERNAL</span>
              <span>{currentUser.name}</span>
            </div>

            <div className="day-divider">
              <span>Сегодня</span>
            </div>

            <div className="message-stack">
              {messages.map((message) =>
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

                      {message.reactions && (
                        <div
                          className={`reaction-row ${
                            message.own ? "reaction-own" : ""
                          }`}
                        >
                          {message.reactions.map((reaction) => (
                            <button
                              type="button"
                              key={`${message.id}-${reaction.emoji}`}
                              className={reaction.mine ? "mine" : ""}
                              onClick={() =>
                                showToast(
                                  `Реакция ${reaction.emoji} сохранена`,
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
                            onClick={() => showToast("Выберите реакцию")}
                          >
                            <SmilePlus size={14} />
                          </button>
                        </div>
                      )}
                    </div>
                  </article>
                ),
              )}
              <div ref={messageEndRef} />
            </div>
          </div>

          <form className="composer-wrap" onSubmit={sendMessage}>
            <div className="composer">
              <IconButton
                label="Прикрепить файл"
                onClick={() =>
                  showToast("Загрузка будет защищена и проверена перед отправкой")
                }
              >
                <Paperclip size={20} />
              </IconButton>
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value.slice(0, 4000))}
                onKeyDown={handleComposerKeyDown}
                placeholder="Сообщение"
                aria-label="Текст сообщения"
                rows={1}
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
                  label="Записать голосовое сообщение"
                  onClick={() => showToast("Голосовые сообщения — этап 2")}
                >
                  <Mic size={20} />
                </IconButton>
              )}
            </div>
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
              <strong>Проект Север</strong>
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
            <Avatar initials="ПС" color="violet" size="large" />
            <strong>Проект Север</strong>
            <span>Клиентский чат · 4 участника</span>
            <div>
              <button
                type="button"
                onClick={() => showToast("Уведомления включены")}
              >
                <Bell size={17} />
                <small>Уведомления</small>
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
                onClick={() => showToast("Чат добавлен в архив")}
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
                Сделка в CRM
              </span>
              <button
                type="button"
                onClick={() => showToast("Открытие CRM будет через deep link")}
              >
                Открыть
              </button>
            </div>
            <strong>Внедрение корпоративного портала</strong>
            <span className="deal-number">D-2408 · 4 800 000 ₽</span>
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
                ["АП", "Артём Петров", "Владелец", "blue"],
                ["МВ", "Мария Волкова", "Заказчик", "rose"],
                ["ИС", "Илья Соколов", "Участник", "mint"],
              ].map(([initials, name, role, color]) => (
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
              <small>Гостевой доступ до 30 июля, 18:00</small>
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
        <button type="button" onClick={() => showToast("Контакты — этап 2")}>
          <Users size={20} />
          <span>Контакты</span>
        </button>
        <button type="button" onClick={() => showToast("Звонки — этап 2")}>
          <Headphones size={20} />
          <span>Звонки</span>
        </button>
        <button type="button" onClick={() => showToast("Избранное — этап 2")}>
          <Star size={20} />
          <span>Ещё</span>
        </button>
      </nav>
    </main>
  );
}
