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
  organizationSlug?: string;
};

type NotificationPatch = Partial<Record<
  "pushEnabled" | "messageNotifications" | "callNotifications" | "showPreviews" | "soundEnabled",
  boolean
>>;

export type BasicProfile = import("@d-chat/contracts").ProfileView;
type ProfilePatch = import("@d-chat/contracts").UpdateProfileRequest;

function validCatalogQuery(params: URLSearchParams) {
  const keys = new Set<string>();
  for (const [key, value] of params) {
    if (keys.has(key)) return false;
    keys.add(key);
    switch (key) {
      case "q": if (value.trim().length > 100 || value.includes("\0")) return false; break;
      case "scope": if (!["INTERNAL", "EXTERNAL"].includes(value)) return false; break;
      case "type": if (!["DIRECT", "GROUP", "CHANNEL", "CLIENT"].includes(value)) return false; break;
      case "limit": if (!/^(?:[1-9]\d?|100)$/.test(value)) return false; break;
      case "cursor": if (!/^[\w-]{1,512}$/.test(value)) return false; break;
      default: return false;
    }
  }
  return true;
}

export interface BackendAdapter {
  watchScans?(show: (state: string) => void): () => void;
  mediaRequest?(path: string, init?: RequestInit): Promise<Response>;
  createChat?(title: string, type: "DIRECT" | "GROUP" | "CLIENT", memberIds: string[], clientNonce: string): Promise<Response>;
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
  updateProfile?(patch: ProfilePatch): Promise<BasicProfile>;
  updateDisplayName?(displayName: string): Promise<BasicProfile>;
  realtimeTicket?(signal:AbortSignal):Promise<Response>;
  stopRealtime?():void;
  onRealtimeStop?(stop:()=>void):()=>void;
  pushRequest(init: RequestInit): Promise<Response>;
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
  revokeAll?(): Promise<Response>;
  getProviders(): Promise<Response>;
  recover?(body: { email: string } | { secret: string; password: string }): Promise<Response>;
  startGoogle?(): Promise<void>;
  startGitHub?(): Promise<void>;
  getWorkspace(signal?: AbortSignal, conversationId?: string): Promise<Response>;
  getConversationPage?(cursor: string, limit: number, signal?:AbortSignal): Promise<Response>;
  getMessages(
    conversationId: string,
    cursor: string | null,
    limit: number,
    signal?:AbortSignal,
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

type NestSession = { user: NestUser };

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
  clientMessageId?:string|null;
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
  scope: "INTERNAL" | "EXTERNAL";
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
  pushRequest: init => edgeFetch("/api/notifications/subscriptions", init),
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
  const organizationSlug = options.organizationSlug?.trim() ?? "";
  async function available(provider: "google" | "github") {
    try {
      const response = await edgeFetch(baseUrl + "/auth/oauth/" + provider + "/availability", {
        signal: AbortSignal.timeout(6000),
      });
      return response.ok && (await response.json() as { available?: unknown }).available === true;
    } catch {
      return false;
    }
  }
  async function startOAuth(provider: "google" | "github") {
    const result = await edgeFetch(baseUrl + "/auth/oauth/" + provider + "/start?returnTo=%2F", {
      method: "POST", headers: { "x-dchat-bff": "1" },
    });
    if (!result.ok) throw new Error("OAuth unavailable");
    const { authorization } = await result.json() as { authorization: string };
    const url = new URL(authorization);
    const endpoint = provider === "github" ? "https://github.com/login/oauth/authorize" : "https://accounts.google.com/o/oauth2/v2/auth";
    if (url.origin + url.pathname !== endpoint || url.username || url.password || url.hash) throw new Error("Invalid provider");
    window.location.assign(url.href);
  }
  const baseUrl = "/api/nest";
  let viewer: NestUser | null = null;
  let generation = 0;
  let refreshPromise: Promise<Response> | null = null;
  const participantsByChat = new Map<string, NestParticipant[]>();
  try {
    window.sessionStorage.removeItem(nestRefreshStorageKey);
  } catch {
    // Cleanup only. Storage may be disabled.
  }

  const disconnects = new Set<()=>void>();
  function stopRealtime(){ for(const stop of disconnects)stop(); disconnects.clear(); }
  let reportScan: ((state: string) => void) | undefined;
  const scans = new Set<AbortController>();
  const scanKey = () => viewer && "dchat.scan." + viewer.tenantId + "." + viewer.id;
  const validId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  function cancelScans(clear = false) {
    for (const controller of scans) controller.abort();
    scans.clear();
    const key = scanKey();
    if (clear && key) {
      try { window.sessionStorage.removeItem(key); } catch { /* unavailable */ }
      reportScan?.("");
    }
  }

  async function pollScan(id: string, avatar: boolean, resume = false, parent?: AbortSignal) {
    const controller = new AbortController();
    scans.add(controller);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000), ...(parent ? [parent] : [])]);
    const key = scanKey();
    try {
      if (!key || !validId.test(id)) throw Error();
      try { window.sessionStorage.setItem(key, (avatar ? "avatar:" : "file:") + id); } catch { /* no reload */ }
      reportScan?.("PENDING");
      for (let i = 0; i < 80; i++) {
        signal.throwIfAborted();
        const response = await request("/media/" + id + "/scan-status", { signal });
        if (!response.ok) throw Error();
        const status = await response.json() as { mediaId: string; scanStatus: string; terminal: boolean };
        signal.throwIfAborted();
        if (status.mediaId !== id || status.terminal !== (status.scanStatus !== "PENDING")) throw Error();
        if (status.scanStatus === "CLEAN") {
          try {
            if (window.sessionStorage.getItem(key)?.endsWith(":" + id)) window.sessionStorage.removeItem(key);
          } catch { /* optional storage */ }
          reportScan?.(resume && !avatar ? "RESELECT" : "CLEAN");
          return;
        }
        if (status.scanStatus !== "PENDING") {
          reportScan?.(status.scanStatus === "INFECTED" ? "INFECTED" : "SCAN_FAILED");
          return false;
        }
        await new Promise(resolve => setTimeout(resolve, 750));
      }
    } catch { /* Never display an upstream error or verdict. */ }
    finally { scans.delete(controller); }
    if (!controller.signal.aborted) reportScan?.("SCAN_FAILED");
    return false;
  }

  async function uploadMedia(route: string, init: RequestInit) {
    const controller = new AbortController();
    scans.add(controller);
    const signal = init.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal;
    const failure = () => Response.json({ error: { message: "Файл не прошёл проверку. Выберите другой файл." } }, { status: 422 });
    try {
      const result = await request(route, { ...init, signal });
      if (!result.ok) return result;
      if (result.status !== 202) return failure();
      const { upload } = await result.json() as { upload?: { id: string; scanStatus: string } };
      signal.throwIfAborted();
      const avatar = route === "/profile/avatar";
      if (upload?.scanStatus !== "PENDING" || !validId.test(upload.id) ||
          await pollScan(upload.id, avatar, false, signal) === false) return failure();
      signal.throwIfAborted();
      if (avatar) {
        const profile = await request("/profile", { signal });
        if (!profile.ok) return failure();
        return Response.json({ profile: await profile.json() });
      }
      return Response.json({ upload: { ...upload, scanStatus: "CLEAN", url: "/api/v1/media/" + upload.id } });
    } finally { scans.delete(controller); }
  }

  function setViewer(user: NestUser | null) {
    if (user?.id !== viewer?.id || user?.tenantId !== viewer?.tenantId) { cancelScans(true); stopRealtime(); participantsByChat.clear(); }
    viewer = user;
  }

  function sessionHeaders() {
    const headers: Record<string, string> = { "x-dchat-bff": "1" };
    if (viewer) headers["x-dchat-viewer"] = viewer.tenantId + ":" + viewer.id;
    return headers;
  }

  async function rotate() {
    const init = { credentials: "same-origin", cache: "no-store", headers: sessionHeaders() } as const;
    async function renew() {
      const result = await fetch(baseUrl + "/auth/refresh", { ...init, method: "POST" });
      if (result.ok) generation++;
      else if (result.status === 401) setViewer(null);
      return result;
    }
    // A different tab may already have rotated while we waited for the lock.
    if (typeof navigator !== "undefined" && navigator.locks) {
      return navigator.locks.request("dchat-nest-refresh", async () => {
        const check = await fetch(baseUrl + "/auth/me", init);
        if (check.ok) generation++;
        if (check.status !== 401 || check.headers.has("x-dchat-session")) return check;
        return renew();
      });
    }
    return renew();
  }

  async function request(
    path: string,
    init: Omit<RequestInit, "body"> & { body?: BodyInit | null | (() => BodyInit | null) } = {},
    retry = true,
  ): Promise<Response> {
    const { body, ...rest } = init;
    const before = generation;
    const response = await fetch(baseUrl + path, {
      ...rest, credentials: "same-origin", cache: "no-store",
      headers: { accept: "application/json", ...rest.headers, ...sessionHeaders() },
      body: typeof body === "function" ? body() : body,
    });
    if (response.status !== 401 || !retry || response.headers.has("x-dchat-session")) return response;
    if (before === generation) {
      refreshPromise ??= rotate().finally(() => { refreshPromise = null; });
      const result = await refreshPromise;
      if (!result.ok) return result.clone();
    }
    return request(path, init, false);
  }

  async function endSession(path: string) {
    cancelScans(true);
    stopRealtime();
    const result = await request(path, { method: "POST" });
    if (result.ok || result.status === 401) setViewer(null);
    return result;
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
      clientMessageId:message.clientMessageId,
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
      scope: chat.scope,
      title:
        chat.title ??
        (chat.type === "DIRECT" ? other?.displayName : undefined) ??
        "Личный диалог",
      avatarUrl: chat.avatarUrl,
      latestId: chat.lastMessage?.id ?? null,
      lastMessageAt: chat.lastMessage?.createdAt ?? chat.updatedAt,
      lastMessagePreview: chat.lastMessage
        ? chat.lastMessage.deletedAt
          ? "Сообщение удалено"
          : (chat.lastMessage.text ??
            (chat.lastMessage.kind === "SYSTEM" ? "Системное сообщение" : "Вложение"))
        : null,
      unreadCount: chat.unreadCount,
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
    if (!payload.user?.id) {
      return normalizedError({ message: "Некорректный ответ сервера" }, 502);
    }
    setViewer(payload.user);
    return Response.json({
      viewer: { ...payload.user, role: payload.user.roles[0]?.toLowerCase() },
      auth: { method: "session" },
      ...nestProviders,
    });
  }

  function postPublic(path: string, body: object) {
    return fetch(baseUrl + path, {
      method: "POST",
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      headers: { "content-type": "application/json", "x-dchat-bff": "1" },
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

  async function updateProfile(patch: ProfilePatch, error = "Не удалось сохранить профиль.") {
    const response = await request("/profile", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!response.ok) throw new Error(error);
    const profile = (await response.json()) as BasicProfile;
    if (viewer) viewer = { ...viewer, displayName: profile.displayName };
    return profile;
  }

  return {
    kind: "nestjs",
    stopRealtime,
    onRealtimeStop(stop){disconnects.add(stop);return ()=>{disconnects.delete(stop)}},
    realtimeTicket(signal){return request("/realtime/ticket",{method:"POST",signal})},
    async getSession() {
      const response = await request("/auth/me");
      const payload = (await response.json().catch(() => ({}))) as NestUser;
      if (response.status === 401) {
        setViewer(null);
        return null;
      }
      if (!response.ok || !payload.id || !payload.email) throw new Error("Session temporarily unavailable");
      setViewer(payload);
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
      return postPublic("/auth/login", { organizationSlug, email, password });
    },
    logout: () => endSession("/auth/logout"),
    revokeAll: () => endSession("/auth/sessions/revoke-all"),
    recover: body => fetch(baseUrl + "/auth/recovery/" + ("email" in body ? "request" : "reset"), {
      method: "POST", cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      headers: { "content-type": "application/json", "x-dchat-bff": "1" },
      body: JSON.stringify(body),
    }),
    startGoogle: () => startOAuth("google"),
    startGitHub: () => startOAuth("github"),
    async getProviders() {
      const [google, github] = await Promise.all([available("google"), available("github")]);
      return Response.json({
        ...nestProviders,
        providers: { ...nestProviders.providers, google, github, local: Boolean(organizationSlug) },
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
      const [chatsResponse, pinsResponse, flagsResponse] = await Promise.all([
        request(`/chats/page?limit=${conversationLimit}`, { signal }),
        request("/pinned-conversations", { signal }),
        request("/feature-flags", { signal }),
      ]);
      if (!chatsResponse.ok) return chatsResponse;
      if (!pinsResponse.ok) return pinsResponse;
      if (!flagsResponse.ok) return flagsResponse;
      const flags = await flagsResponse.json() as import("@d-chat/contracts").EffectiveFlags;
      if (!flags || typeof flags.voice_messages !== "boolean" || typeof flags.video_messages !== "boolean" ||
          typeof flags.message_forwarding !== "boolean" || typeof flags.external_guests !== "boolean") {
        return normalizedError({ message: "Не удалось получить настройки функций" }, 502);
      }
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
          voice_messages: flags.voice_messages,
          video_messages: flags.video_messages,
          message_forwarding: flags.message_forwarding,
          external_guests: flags.external_guests,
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
    async getConversationPage(cursor, limit,signal) {
      const response = await request(
        `/chats/page?limit=${limit}`+(cursor?"&cursor="+encodeURIComponent(cursor):""),{signal},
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
    getMessages(conversationId, cursor, limit, signal) {
      return messagePage(conversationId, cursor, limit,signal);
    },
    watchScans(show) {
      reportScan = show;
      const key = scanKey();
      try {
        const saved = key && window.sessionStorage.getItem(key);
        if (saved) {
          const [kind, id] = saved.split(":");
          if (validId.test(id)) void pollScan(id, kind === "avatar", true);
        }
      } catch { /* optional storage */ }
      return () => { reportScan = undefined; cancelScans(); };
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
        return uploadMedia(route, { ...init, body: form });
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
    pushRequest: init => request("/notifications/subscriptions", init),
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
      if (url.pathname === "/admin/chats" && path.startsWith("/admin/chats") && !url.hash &&
          url.origin === "https://admin.invalid" && (init.method ?? "GET") === "GET" &&
          init.body == null && validCatalogQuery(url.searchParams)) {
        return request(url.pathname + url.search, init);
      }
      if (path === "/admin/overview" && (init.method ?? "GET") === "GET" && !init.body) {
        return request(path, init);
      }
      if (url.origin !== "https://admin.invalid" ||
          !/^\/(admin\/reports(\/report_[a-f0-9-]+)?|admin\/audit|admin\/feature-flags(\/(voice_messages|video_messages|message_forwarding|external_guests))?|(admin\/users|invitations)(\/[a-f0-9-]+)?)$/i.test(url.pathname)) {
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
    updateProfile: patch => updateProfile(patch),
    updateDisplayName: displayName => updateProfile({ displayName }, "Не удалось сохранить имя."),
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
