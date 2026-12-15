export type UiBackend = "edge" | "nestjs";
export type BackendAuthMethod = "sites" | "session";

export type BackendViewer = {
  id?: string;
  displayName: string;
  email: string;
  role?: string;
  roles?: string[];
  tenantId?: string;
};

export type BackendProviders = Partial<{
  local: boolean;
  github: boolean;
  google: boolean;
}>;

export type BackendSession = {
  viewer: BackendViewer;
  method: BackendAuthMethod;
  providers?: BackendProviders;
};

export type BackendAdapterOptions = {
  registrationAvailable?: boolean;
  apiOrigin?: string;
  organizationSlug?: string;
};

type NotificationPatch = Partial<Record<
  "pushEnabled" | "messageNotifications" | "callNotifications" | "showPreviews" | "soundEnabled",
  boolean
>>;

export type BasicProfile = {
  displayName: string;
  email: string;
  avatarUrl: string | null;
};

export interface BackendAdapter {
  mediaRequest?(path: string, init?: RequestInit): Promise<Response>;
  createChat?(title: string, type: "DIRECT" | "GROUP", memberIds: string[], clientNonce: string): Promise<Response>;
  deleteChat?(id: string): Promise<Response>;
  addMember?(chatId: string, userId: string): Promise<Response>;
  removeMember?(chatId: string, userId: string): Promise<Response>;
  searchUsers?(query: string, limit: number, signal: AbortSignal): Promise<Response>;
  getContacts?(signal: AbortSignal): Promise<Response>;
  setContact?(userId: string, saved: boolean): Promise<Response>;
  register?(input: { email: string; displayName: string; password: string; clientNonce: string }): Promise<Response>;
  verifyEmail?(challenge: string, code: string): Promise<Response>;
  issueInvitation?(email: string, chatId?: string): Promise<Response>;
  acceptInvitation?(input: {
    token: string;
    mode: "existing" | "local";
    displayName?: string;
    password?: string;
    clientNonce: string;
  }): Promise<Response>;
  admin?(path: string, init?: RequestInit): Promise<Response>;
  getBasicProfile?(signal: AbortSignal): Promise<BasicProfile>;
  updateDisplayName?(displayName: string): Promise<BasicProfile>;
  getNotificationPreferences(signal: AbortSignal): Promise<Response>;
  updateNotificationPreferences(patch: NotificationPatch): Promise<Response>;
  readonly kind: UiBackend;
  getSession(): Promise<BackendSession | null>;
  login(input: {
    email: string;
    password: string;
    clientNonce: string;
  }): Promise<Response>;
  logout(): Promise<Response>;
  getProviders(): Promise<Response>;
  getWorkspace(signal?: AbortSignal, conversationId?: string): Promise<Response>;
  getConversationPage?(cursor: string, limit: number): Promise<Response>;
  getMessages(
    conversationId: string,
    cursor: string | null,
    limit: number,
  ): Promise<Response>;
  sendMessage?(
    conversationId: string,
    input: {
      text: string;
      clientNonce: string;
      kind?: "file" | "voice" | "video";
      mediaId?: string;
      copyMedia?: boolean;
      replyToId?: string;
      forwardedFromId?: string;
    },
  ): Promise<Response>;
  getChatNotifications(conversationId: string, signal: AbortSignal): Promise<Response>;
  setChatMuted(conversationId: string, muted: boolean): Promise<Response>;
  getTopic?(id: string, signal: AbortSignal): Promise<Response>;
  setTopic?(id: string, messageId: string | null): Promise<Response>;
  replacePinnedConversations?(conversationIds: string[]): Promise<Response>;
  markMessageRead?(conversationId: string, messageId: string): Promise<Response>;
  toggleReaction?(
    conversationId: string,
    messageId: string,
    input: { emoji: string; clientNonce: string },
  ): Promise<Response>;
  reportMessage?(
    messageId: string,
    input: {
      reason: "spam" | "harassment" | "sensitive" | "data_leak" | "other";
      details?: string;
      clientNonce: string;
    },
  ): Promise<Response>;
}

type EdgeSessionResponse = {
  viewer?: {
    id?: string;
    displayName?: string;
    email?: string;
    role?: string;
  };
  auth?: { method?: BackendAuthMethod };
  providers?: BackendProviders;
};

type NestUser = {
  id: string;
  tenantId: string;
  email: string;
  displayName: string;
  roles: string[];
};

type NestSession = {
  user: NestUser;
  tokens: {
    accessToken: string;
    refreshToken: string;
    accessTokenExpiresInSeconds: number;
    refreshTokenExpiresAt: string;
  };
};

type NestParticipant = {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  role: "OWNER" | "ADMIN" | "MEMBER" | "GUEST";
  canPost: boolean;
};

type NestReply = {
  id: string;
  senderId: string | null;
  kind: "TEXT" | "SYSTEM" | "FILE" | "IMAGE" | "VOICE" | "VIDEO";
  text: string | null;
  deletedAt: string | null;
};

type NestMessage = {
  media?: import("@d-chat/contracts").MediaView;
  id: string;
  chatId: string;
  senderId: string | null;
  kind: "TEXT" | "SYSTEM" | "FILE" | "IMAGE" | "VOICE" | "VIDEO";
  text: string | null;
  replyToMessageId: string | null;
  replyTo?: NestReply | null;
  forwardedFromMessageId: string | null;
  reactions: Array<{ emoji: string; count: number; mine: boolean }>;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
};

type NestChat = {
  id: string;
  type: "DIRECT" | "GROUP" | "CHANNEL" | "CLIENT";
  title: string | null;
  avatarUrl: string | null;
  unreadCount: number;
  lastMessage: NestMessage | null;
  participants: NestParticipant[];
  crmLink: { entityType: string; externalId: string } | null;
  updatedAt: string;
};

const nestRefreshStorageKey = "dchat:nestjs:refresh-token:v1";
const nestProviders = {
  providers: { local: true, github: false, google: false },
  emailRegistrationAvailable: false,
};

function edgeFetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(path, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
  });
}

function chatNotifications(conversationId: string) {
  return `/conversations/${encodeURIComponent(conversationId)}/notification-preferences`;
}

function muteRequest(muted: boolean): RequestInit {
  return {
    method: "PATCH",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ mode: muted ? "muted" : "all", mutedUntil: null }),
  };
}

function notificationPatch(patch: NotificationPatch): RequestInit {
  return {
    method: "PATCH",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(patch),
  };
}

const edgeAdapter: BackendAdapter = {
  getNotificationPreferences(signal) {
    return edgeFetch("/api/notifications/preferences", { signal });
  },
  updateNotificationPreferences(patch) {
    return edgeFetch("/api/notifications/preferences", notificationPatch(patch));
  },
  getChatNotifications(id, signal) {
    return edgeFetch(`/api${chatNotifications(id)}`, { signal, headers: { accept: "application/json" } });
  },
  setChatMuted(id, muted) {
    return edgeFetch(`/api${chatNotifications(id)}`, muteRequest(muted));
  },
  kind: "edge",
  async getSession() {
    const response = await edgeFetch("/api/auth/me");
    const payload = (await response.json().catch(() => ({}))) as EdgeSessionResponse;
    const viewer = payload.viewer;
    if (!response.ok || !viewer?.displayName || !viewer.email) return null;
    return {
      viewer: {
        id: viewer.id,
        displayName: viewer.displayName,
        email: viewer.email,
        role: viewer.role,
      },
      method: payload.auth?.method === "sites" ? "sites" : "session",
      providers: payload.providers,
    };
  },
  login({ email, password, clientNonce }) {
    return edgeFetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, clientNonce }),
    });
  },
  logout() {
    return edgeFetch("/api/auth/logout", { method: "POST" });
  },
  getProviders() {
    return edgeFetch("/api/auth/providers");
  },
  getWorkspace(signal) {
    return edgeFetch("/api/bootstrap", {
      headers: { accept: "application/json" },
      signal,
    });
  },
  getMessages(conversationId, cursor, limit) {
    const cursorQuery = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
    return edgeFetch(
      `/api/conversations/${encodeURIComponent(conversationId)}/messages?limit=${limit}${cursorQuery}`,
      { headers: { accept: "application/json" } },
    );
  },
};

function readStoredRefreshToken(): string | null {
  try {
    return window.sessionStorage.getItem(nestRefreshStorageKey);
  } catch {
    return null;
  }
}

function storeRefreshToken(token: string | null): void {
  try {
    if (token) window.sessionStorage.setItem(nestRefreshStorageKey, token);
    else window.sessionStorage.removeItem(nestRefreshStorageKey);
  } catch {
    // The in-memory session still works when browser storage is unavailable.
  }
}

function normalizedError(payload: unknown, status: number): Response {
  const source = payload as {
    code?: string;
    message?: string | string[];
    error?: { code?: string; message?: string };
  };
  return Response.json(
    {
      error: {
        code: source.error?.code ?? source.code,
        message:
          source.error?.message ??
          (Array.isArray(source.message) ? source.message.join(" ") : source.message),
      },
    },
    { status },
  );
}

function createNestAdapter(options: BackendAdapterOptions): BackendAdapter {
  const apiOrigin = options.apiOrigin?.trim().replace(/\/$/, "") ?? "";
  const organizationSlug = options.organizationSlug?.trim() ?? "";
  const baseUrl = `${apiOrigin}/api/v1`;
  let accessToken: string | null = null;
  let viewer: NestUser | null = null;
  let refreshPromise: Promise<void> | null = null;
  const participantsByChat = new Map<string, NestParticipant[]>();

  function applySession(session: NestSession): void {
    accessToken = session.tokens.accessToken;
    viewer = session.user;
    storeRefreshToken(session.tokens.refreshToken);
  }

  function clearSession(): void {
    accessToken = null;
    viewer = null;
    participantsByChat.clear();
    storeRefreshToken(null);
  }

  async function refresh(signal?: AbortSignal): Promise<void> {
    if (refreshPromise) return refreshPromise;
    const refreshToken = readStoredRefreshToken();
    if (!refreshToken) throw new Error("NestJS refresh token is unavailable");
    refreshPromise = (async () => {
      try {
        const response = await fetch(`${baseUrl}/auth/refresh`, {
          method: "POST",
          credentials: "omit",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ refreshToken }),
          signal,
        });
        const payload = (await response.json().catch(() => ({}))) as NestSession;
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) clearSession();
          throw new Error("NestJS session refresh was rejected");
        }
        if (!payload.tokens?.accessToken || !payload.user) {
          clearSession();
          throw new Error("NestJS session refresh returned an invalid session");
        }
        applySession(payload);
      } finally {
        refreshPromise = null;
      }
    })();
    return refreshPromise;
  }

  async function request(
    path: string,
    init: Omit<RequestInit, "body"> & {
      body?: BodyInit | null | (() => BodyInit | null);
    } = {},
    retry = true,
  ): Promise<Response> {
    if (!accessToken && readStoredRefreshToken()) await refresh(init.signal ?? undefined);
    const { body, ...rest } = init;
    const response = await fetch(`${baseUrl}${path}`, {
      ...rest,
      credentials: "omit",
      headers: {
        accept: "application/json",
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        ...rest.headers,
      },
      body: typeof body === "function" ? body() : body,
    });
    if (response.status !== 401 || !retry || !readStoredRefreshToken()) return response;
    try {
      await refresh(init.signal ?? undefined);
    } catch {
      return response;
    }
    return request(path, init, false);
  }

  function senderFor(
    message: Pick<NestMessage, "chatId" | "kind" | "senderId">,
  ): {
    id: string;
    displayName: string;
    email?: string;
    avatarUrl?: string | null;
    role?: string;
    roles?: string[];
  } {
    if (message.kind === "SYSTEM" || !message.senderId) {
      return { id: "system", displayName: "DChat" };
    }
    if (viewer?.id === message.senderId) {
      return {
        id: viewer.id,
        displayName: viewer.displayName,
        email: viewer.email,
        role: viewer.roles[0]?.toLowerCase(),
        roles: viewer.roles.map((role) => role.toLowerCase()),
      };
    }
    const participant = participantsByChat
      .get(message.chatId)
      ?.find((item) => item.userId === message.senderId);
    return participant
      ? {
          id: participant.userId,
          displayName: participant.displayName,
          avatarUrl: participant.avatarUrl,
          role: participant.role.toLowerCase(),
        }
      : { id: message.senderId, displayName: "Участник" };
  }

  function normalizeMessage(message: NestMessage) {
    return {
      id: message.id,
      conversationId: message.chatId,
      kind:
        message.kind === "SYSTEM"
          ? "system"
          : message.kind === "TEXT"
            ? "text"
            : message.kind === "VOICE"
              ? "voice"
              : message.kind === "VIDEO" ? "video" : "file",
      media: message.deletedAt ? undefined : message.media,
      body: message.deletedAt ? "Сообщение удалено" : (message.text ?? "Вложение"),
      status: message.deletedAt ? "deleted" : message.editedAt ? "edited" : "visible",
      createdAt: message.createdAt,
      sender: senderFor(message),
      deliveryStatus: "sent",
      reactions: message.reactions,
      replyToId: message.replyToMessageId,
      replyTo: message.replyTo
        ? {
            id: message.replyTo.id,
            body: message.replyTo.deletedAt
              ? "Сообщение удалено"
              : (message.replyTo.text ?? "Вложение"),
            sender: senderFor({
              chatId: message.chatId,
              kind: message.replyTo.kind,
              senderId: message.replyTo.senderId,
            }),
          }
        : null,
      forwardedFromId: message.forwardedFromMessageId,
    };
  }

  function normalizeChat(chat: NestChat) {
    participantsByChat.set(chat.id, chat.participants);
    const membership = chat.participants.find((item) => item.userId === viewer?.id);
    const other = chat.participants.find((item) => item.userId !== viewer?.id);
    const kind =
      chat.type === "DIRECT"
        ? "direct"
        : chat.type === "CHANNEL"
          ? "channel"
          : chat.type === "CLIENT"
            ? "customer"
            : "group";
    return {
      id: chat.id,
      kind,
      roomType: "chat",
      title:
        chat.title ??
        (chat.type === "DIRECT" ? other?.displayName : undefined) ??
        "Личный диалог",
      avatarUrl: chat.avatarUrl,
      lastMessageAt: chat.lastMessage?.createdAt ?? chat.updatedAt,
      lastMessagePreview: chat.lastMessage
        ? chat.lastMessage.deletedAt
          ? "Сообщение удалено"
          : (chat.lastMessage.text ??
            (chat.lastMessage.kind === "SYSTEM" ? "Системное сообщение" : "Вложение"))
        : null,
      unreadCount: chat.unreadCount,
      securityLevel: "standard",
      memberRole: membership?.role.toLowerCase() ?? "member",
      canPost: membership?.canPost === true,
      crm: chat.crmLink
        ? { entityType: chat.crmLink.entityType, entityId: chat.crmLink.externalId }
        : null,
      members: chat.participants.map((participant) => ({
        id: participant.userId,
        displayName: participant.displayName,
        avatarUrl: participant.avatarUrl,
        role: participant.role.toLowerCase(),
        conversationRole: participant.role.toLowerCase(),
        canPost: participant.canPost,
      })),
    };
  }

  async function acceptSession(response: Response): Promise<Response> {
    const payload = (await response.json().catch(() => ({}))) as Partial<NestSession> & {
      verification?: unknown;
    };
    if (!response.ok) return normalizedError(payload, response.status);
    if (payload.verification) return Response.json({ verification: payload.verification }, { status: 202 });
    if (!payload.user?.id || !payload.tokens?.accessToken || !payload.tokens.refreshToken) {
      return normalizedError({ message: "Некорректный ответ сервера" }, 502);
    }
    applySession({ user: payload.user, tokens: payload.tokens });
    return Response.json({
      viewer: { ...payload.user, role: payload.user.roles[0]?.toLowerCase() },
      auth: { method: "session" },
      ...nestProviders,
    });
  }

  function postPublic(path: string, body: object) {
    return fetch(baseUrl + path, {
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(acceptSession);
  }

  async function chatMutation(path: string, body?: object) {
    const response = await request(path, body ? {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    } : { method: "DELETE" });
    if (!response.ok) return response;
    const { chat, deduplicated } = await response.json() as { chat: NestChat; deduplicated?: boolean };
    return Response.json({ conversation: normalizeChat(chat), deduplicated }, { status: response.status });
  }

  async function topic(id: string, init: RequestInit) {
    const response = await request(`/conversations/${encodeURIComponent(id)}/pin`, init);
    if (!response.ok) return response;
    const payload = (await response.json()) as {
      conversationId: string;
      pin: { kind: NestMessage["kind"] } | null;
    };
    const pin = payload.pin;
    return Response.json({
      ...payload,
      pin: pin && { ...pin, kind: pin.kind === "IMAGE" ? "file" : pin.kind.toLowerCase() },
    });
  }

  async function messagePage(
    conversationId: string,
    cursor: string | null,
    limit: number,
    signal?: AbortSignal,
  ) {
    const cursorQuery = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
    const response = await request(
      `/chats/${encodeURIComponent(conversationId)}/messages?limit=${limit}${cursorQuery}`,
      { signal },
    );
    if (!response.ok) return response;
    const payload = (await response.json()) as {
      items: NestMessage[];
      nextCursor: string | null;
    };
    return Response.json({
      messages: payload.items.slice().reverse().map(normalizeMessage),
      cursor: payload.nextCursor,
    });
  }

  return {
    kind: "nestjs",
    async getSession() {
      if (!accessToken && !readStoredRefreshToken()) return null;
      if (!accessToken) await refresh();
      const response = await request("/auth/me");
      const payload = (await response.json().catch(() => ({}))) as NestUser;
      if (!response.ok || !payload.id || !payload.email) return null;
      viewer = payload;
      return {
        viewer: {
          id: payload.id,
          tenantId: payload.tenantId,
          displayName: payload.displayName,
          email: payload.email,
          role: payload.roles[0]?.toLowerCase(),
          roles: payload.roles.map((role) => role.toLowerCase()),
        },
        method: "session",
        providers: nestProviders.providers,
      };
    },
    async login({ email, password }) {
      if (!organizationSlug) {
        return normalizedError(
          { code: "BACKEND_NOT_CONFIGURED", message: "Organization slug is not configured." },
          503,
        );
      }
      const response = await fetch(`${baseUrl}/auth/login`, {
        method: "POST",
        credentials: "omit",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ organizationSlug, email, password }),
      });
      const payload = (await response.json().catch(() => ({}))) as NestSession & {
        code?: string;
        message?: string | string[];
      };
      if (!response.ok || !payload.tokens?.accessToken || !payload.user) {
        clearSession();
        return normalizedError(payload, response.status);
      }
      applySession(payload);
      return Response.json({
        viewer: {
          id: payload.user.id,
          displayName: payload.user.displayName,
          email: payload.user.email,
          role: payload.user.roles[0]?.toLowerCase(),
        },
        auth: { method: "session" },
        ...nestProviders,
      });
    },
    async logout() {
      if (!accessToken && !readStoredRefreshToken()) return new Response(null, { status: 204 });
      const response = await request("/auth/logout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: () => JSON.stringify({ refreshToken: readStoredRefreshToken() }),
      });
      if (response.ok || response.status === 401) {
        clearSession();
        return new Response(null, { status: 204 });
      }
      return response;
    },
    async getProviders() {
      return Response.json({
        ...nestProviders,
        providers: { ...nestProviders.providers, local: Boolean(organizationSlug) },
        emailRegistrationAvailable: Boolean(options.registrationAvailable && organizationSlug),
      });
    },
    async getWorkspace(signal, requestedConversationId) {
      if (!viewer) {
        const session = await this.getSession();
        if (!session) return normalizedError({ code: "UNAUTHORIZED" }, 401);
      }
      const conversationLimit = 50;
      const previewMessageLimit = 30;
      const memberPreviewLimit = 100;
      const [chatsResponse, pinsResponse] = await Promise.all([
        request(`/chats/page?limit=${conversationLimit}`, { signal }),
        request("/pinned-conversations", { signal }),
      ]);
      if (!chatsResponse.ok) return chatsResponse;
      if (!pinsResponse.ok) return pinsResponse;
      const [chatPage, pins] = (await Promise.all([
        chatsResponse.json(),
        pinsResponse.json(),
      ])) as [
        { items: NestChat[]; nextCursor: string | null },
        { pinnedConversationIds: string[] },
      ];
      const initialChatIds = new Set(chatPage.items.map((chat) => chat.id));
      const additionalChatIds = [...new Set([
        ...pins.pinnedConversationIds.filter((id) => !initialChatIds.has(id)),
        ...(requestedConversationId && !initialChatIds.has(requestedConversationId)
          ? [requestedConversationId]
          : []),
      ])];
      const additionalResponses = await Promise.all(
        additionalChatIds.map((id) =>
          request(`/chats/${encodeURIComponent(id)}`, { signal }),
        ),
      );
      const failedAdditional = additionalResponses.find(
        (response) =>
          !response.ok && ![400, 403, 404].includes(response.status),
      );
      if (failedAdditional) return failedAdditional;
      const additionalChats = (await Promise.all(
        additionalResponses.map((response) =>
          response.ok ? response.json() : null,
        ),
      )) as Array<NestChat | null>;
      const workspaceChats = [
        ...chatPage.items,
        ...additionalChats.filter((chat): chat is NestChat => chat !== null),
      ];
      const conversations = workspaceChats.map(normalizeChat);
      const previewedChats = workspaceChats.slice(0, 6);
      const messageResponses = await Promise.all(
        previewedChats.map((chat) =>
          messagePage(chat.id, null, previewMessageLimit, signal),
        ),
      );
      const failedMessage = messageResponses.find((response) => !response.ok);
      if (failedMessage) return failedMessage;
      const messagePayloads = (await Promise.all(
        messageResponses.map((response) => response.json()),
      )) as Array<{ messages: unknown[] }>;
      const messagesByConversation: Record<string, unknown[]> = Object.fromEntries(
        workspaceChats.map((chat) => [chat.id, []]),
      );
      previewedChats.forEach((chat, index) => {
        messagesByConversation[chat.id] = messagePayloads[index]!.messages;
      });
      const currentViewer = viewer!;
      const roles = currentViewer.roles.map((role) => role.toLowerCase());
      return Response.json({
        viewer: {
          id: currentViewer.id,
          displayName: currentViewer.displayName,
          email: currentViewer.email,
          role: roles[0],
          roles,
          isAdmin: roles.includes("owner") || roles.includes("admin"),
        },
        conversations,
        messagesByConversation,
        featureFlags: {
          calls: false,
          voice_messages: false,
          video_messages: false,
          message_forwarding: true,
          external_guests: false,
        },
        pinnedConversationIds: pins.pinnedConversationIds,
        cursor: chatPage.nextCursor,
        conversationPage: {
          limit: conversationLimit,
          hasMore: chatPage.nextCursor !== null,
          cursor: chatPage.nextCursor,
          previewMessageLimit,
          memberPreviewLimit,
          previewedConversationIds: previewedChats.map((chat) => chat.id),
        },
      });
    },
    async getConversationPage(cursor, limit) {
      const response = await request(
        `/chats/page?limit=${limit}&cursor=${encodeURIComponent(cursor)}`,
      );
      if (!response.ok) return response;
      const payload = (await response.json()) as {
        items: NestChat[];
        nextCursor: string | null;
      };
      return Response.json({
        conversations: payload.items.map(normalizeChat),
        cursor: payload.nextCursor,
      });
    },
    getMessages(conversationId, cursor, limit) {
      return messagePage(conversationId, cursor, limit);
    },
    mediaRequest(path, init = {}) {
      const route = path.replace(/^\/api(?:\/v1)?\//, "/");
      if (!/^\/(?:conversations\/[a-f0-9-]+\/media(?:\/access)?|media\/[a-f0-9-]+|users\/[a-f0-9-]+\/avatar|profile\/avatar)$/i.test(route)) {
        throw new Error("Unsupported media endpoint");
      }
      if (init.body instanceof FormData) {
        const original = init.body;
        const form = new FormData();
        for (const key of ["purpose", "durationMs", "file"]) {
          const value = original.get(key);
          // MediaRecorder may include an unquoted codec list in the multipart MIME.
          if (value instanceof File && value.type.includes(";")) {
            form.append(key, value.slice(0, value.size, value.type.split(";")[0]), value.name);
          } else if (value !== null) {
            form.append(key, value);
          }
        }
        return request(route, { ...init, body: form });
      }
      return request(route, init);
    },
    async sendMessage(conversationId, input) {
      const response = await request(
        `/chats/${encodeURIComponent(conversationId)}/messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: () =>
            JSON.stringify({
              text: input.text,
              clientMessageId: input.clientNonce,
              kind: input.kind?.toUpperCase(),
              mediaId: input.mediaId,
              copyMedia: input.copyMedia,
              replyToMessageId: input.replyToId,
              forwardedFromMessageId: input.forwardedFromId,
            }),
        },
      );
      if (!response.ok) return response;
      const message = (await response.json()) as NestMessage;
      return Response.json({ message: normalizeMessage(message), outboxEventId: null });
    },
    getChatNotifications(id, signal) {
      return request(chatNotifications(id), { signal });
    },
    setChatMuted(id, muted) {
      return request(chatNotifications(id), muteRequest(muted));
    },
    getNotificationPreferences(signal) {
      return request("/notifications/preferences", { signal });
    },
    updateNotificationPreferences(patch) {
      return request("/notifications/preferences", notificationPatch(patch));
    },
    createChat(title, type, memberIds, clientNonce) {
      return chatMutation("/chats", { title, type, memberIds, clientNonce });
    },
    async deleteChat(id) {
      const response = await request(`/chats/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (response.ok) participantsByChat.delete(id);
      return response;
    },
    addMember(id, userId) {
      return chatMutation(`/chats/${encodeURIComponent(id)}/members`, { userId });
    },
    removeMember(id, userId) {
      return chatMutation(`/chats/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`);
    },
    searchUsers(query, limit, signal) {
      return request(`/users/search?q=${encodeURIComponent(query)}&limit=${limit}`, { signal });
    },
    getContacts(signal) {
      return request("/contacts?limit=100", { signal });
    },
    setContact(userId, saved) {
      return saved
        ? request("/contacts", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ userId }),
          })
        : request(`/contacts?userId=${encodeURIComponent(userId)}`, { method: "DELETE" });
    },
    register(input) {
      if (!organizationSlug || !options.registrationAvailable) {
        return Promise.resolve(normalizedError({ message: "Регистрация недоступна" }, 503));
      }
      return postPublic("/auth/register", { ...input, organizationSlug });
    },
    verifyEmail(challenge, code) {
      return postPublic("/auth/verify-email", { challenge, code });
    },
    issueInvitation(email, chatId) {
      return request("/invitations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, chatId, expiresInHours: 72 }),
      });
    },
    acceptInvitation(input) {
      if (input.mode === "local") return postPublic("/invitations/accept", input);
      return request("/invitations/accept", {
        method: "POST",
        referrerPolicy: "no-referrer",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      }).then(acceptSession);
    },
    admin(path, init = {}) {
      const url = new URL(path, "https://admin.invalid");
      if (url.origin !== "https://admin.invalid" ||
          !/^\/(admin\/reports(\/report_[a-f0-9-]+)?|admin\/audit|(admin\/users|invitations)(\/[a-f0-9-]+)?)$/i.test(url.pathname)) {
        throw new Error("Unsupported admin endpoint");
      }
      return request(url.pathname + url.search, {
        ...init,
        headers: init.body ? { "content-type": "application/json" } : {},
      });
    },
    async getBasicProfile(signal) {
      const response = await request("/profile", { signal });
      if (!response.ok) throw new Error("Не удалось загрузить профиль.");
      return (await response.json()) as BasicProfile;
    },
    async updateDisplayName(displayName) {
      const response = await request("/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ displayName }),
      });
      if (!response.ok) throw new Error("Не удалось сохранить имя.");
      const profile = (await response.json()) as BasicProfile;
      if (viewer) viewer = { ...viewer, displayName: profile.displayName };
      return profile;
    },
    getTopic(id, signal) {
      return topic(id, { signal });
    },
    setTopic(id, messageId) {
      return topic(id, messageId === null
        ? { method: "DELETE" }
        : {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ messageId }),
          });
    },
    replacePinnedConversations(conversationIds) {
      return request("/pinned-conversations", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationIds }),
      });
    },
    markMessageRead(conversationId, messageId) {
      return request(`/chats/${encodeURIComponent(conversationId)}/read`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: () => JSON.stringify({ messageId }),
      });
    },
    toggleReaction(conversationId, messageId, input) {
      return request(
        `/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/reactions`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: () => JSON.stringify(input),
        },
      );
    },
    reportMessage(messageId, input) {
      return request(`/messages/${encodeURIComponent(messageId)}/report`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: () => JSON.stringify(input),
      });
    },
  };
}

export function readUiBackend(value: unknown): UiBackend {
  return value === "nestjs" ? "nestjs" : "edge";
}

export function createBackendAdapter(
  value: unknown,
  options: BackendAdapterOptions = {},
): BackendAdapter {
  return readUiBackend(value) === "nestjs" ? createNestAdapter(options) : edgeAdapter;
}
