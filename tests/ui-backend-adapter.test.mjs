import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

async function loadBackend() {
  const input = await source("app/backend.ts");
  const output = ts.transpileModule(input, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

function mockBrowser(t, fetchMock, locks) {
  const values = new Map();
  const browser = {
    sessionStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    },
    navigator: locks ? { locks } : {},
  };
  // Node's navigator may expose native Web Locks. Only opt in explicitly.
  for (const [key, value] of Object.entries({ fetch: fetchMock, window: browser, navigator: browser.navigator })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  return values;
}

const user = {
  id: "user-1",
  tenantId: "tenant-1",
  email: "owner@example.test",
  displayName: "Тестовый владелец",
  roles: ["OWNER"],
};

test("UI backend flag defaults to Edge and NestJS settings are forwarded", async () => {
  const [page, example, compose, cloudCompose, workerEnv, worker] = await Promise.all([
    source("app/page.tsx"),
    source(".env.example"),
    source("docker-compose.yml"),
    source("docker-compose.cloud.yml"),
    source("docker/write-worker-env.mjs"),
    source("worker/index.ts"),
  ]);

  assert.match(page, /backend=\{process\.env\.DCHAT_UI_BACKEND\}/u);
  assert.doesNotMatch(page, /DCHAT_NEST_API_ORIGIN/u);
  assert.match(page, /organizationSlug=\{process\.env\.DCHAT_NEST_ORGANIZATION_SLUG\}/u);
  assert.match(example, /DCHAT_UI_BACKEND=edge/u);
  assert.match(example, /DCHAT_NEST_API_ORIGIN=http:\/\/localhost:3001/u);
  assert.match(compose, /DCHAT_UI_BACKEND:\s*\$\{DCHAT_UI_BACKEND:-edge\}/u);
  assert.match(compose, /DCHAT_NEST_ORGANIZATION_SLUG:/u);
  assert.match(cloudCompose, /DCHAT_NEST_API_ORIGIN:\s*""/u);
  assert.match(workerEnv, /"DCHAT_UI_BACKEND"/u);
  assert.match(workerEnv, /"DCHAT_NEST_API_ORIGIN"/u);
  assert.match(workerEnv, /"DCHAT_NEST_ORGANIZATION_SLUG"/u);
  assert.match(worker, /DCHAT_UI_BACKEND === "nestjs"/u);
  assert.match(worker, /"connect-src 'self'"/u);
});

test("session and workspace loading use the adapter with Edge and read-only guards", async () => {
  const [backend, experience, shell] = await Promise.all([
    source("app/backend.ts"),
    source("app/DChatExperience.tsx"),
    source("app/DChatShell.tsx"),
  ]);

  assert.match(backend, /export interface BackendAdapter/u);
  assert.match(backend, /return value === "nestjs" \? "nestjs" : "edge"/u);
  assert.match(backend, /createNestAdapter\(options\) : edgeAdapter/u);
  assert.match(experience, /createBackendAdapter\(platformUser \? "edge" : backend/u);
  assert.match(experience, /backendAdapter\.getSession\(\)/u);
  assert.match(experience, /backendAdapter\.getProviders\(\)/u);
  assert.match(experience, /backendAdapter\.logout\(\)/u);
  assert.doesNotMatch(experience, /fetch\("\/api\/auth\/me"/u);
  assert.match(shell, /backendAdapter\.getWorkspace\(\s*controller\.signal,\s*notificationConversationId \?\? undefined,/u);
  assert.match(shell, /backendAdapter\.getMessages\(/u);
  assert.match(shell, /const readOnly = backendAdapter\.kind === "nestjs"/u);
  assert.match(shell, /if \(mediaUnavailable\) return;/u);
  assert.doesNotMatch(shell, /fetch\("\/api\/bootstrap"/u);
});

test("NestJS login sends organization slug and normalizes a read-only workspace", async (t) => {
  const calls = [];
  mockBrowser(t, async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    if (url.endsWith("/chats/page?limit=50")) {
      return Response.json({
        items: [{
          id: "chat-1",
          type: "DIRECT",
          title: null,
          avatarUrl: null,
          unreadCount: 2,
          lastMessage: null,
          participants: [
            { userId: user.id, displayName: user.displayName, avatarUrl: null, role: "OWNER", canPost: true },
            { userId: "user-2", displayName: "Собеседник", avatarUrl: null, role: "MEMBER", canPost: true },
          ],
          crmLink: null,
          updatedAt: "2026-11-26T10:00:00.000Z",
        }],
        nextCursor: null,
      });
    }
    if (url === "/api/nest/feature-flags") return Response.json({
      external_guests:true, voice_messages:true, video_messages:false, message_forwarding:false,
    });
    if (url.endsWith("/pinned-conversations")) {
      return Response.json({ pinnedConversationIds: ["chat-1"] });
    }
    if (url.includes("/chats/chat-1/messages")) {
      return Response.json({
        items: [
          { id: "message-2", chatId: "chat-1", senderId: "user-2", kind: "TEXT", text: "Новое", replyToMessageId: null, forwardedFromMessageId: null, reactions: [], createdAt: "2026-11-26T10:02:00.000Z", editedAt: null, deletedAt: null },
          { id: "message-1", chatId: "chat-1", senderId: "user-2", kind: "TEXT", text: "Старое", replyToMessageId: null, forwardedFromMessageId: null, reactions: [], createdAt: "2026-11-26T10:01:00.000Z", editedAt: null, deletedAt: null },
        ],
        nextCursor: "older",
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const adapter = createBackendAdapter("nestjs", {
    organizationSlug: "preview-tenant",
  });
  assert.equal(adapter.kind, "nestjs");
  const login = await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });
  assert.equal(login.status, 200);
  const loginCall = calls.find((call) => call.url.endsWith("/auth/login"));
  assert.deepEqual(JSON.parse(loginCall.init.body), {
    organizationSlug: "preview-tenant",
    email: user.email,
    password: "password-1",
  });
  assert.equal(loginCall.init.credentials, "same-origin");

  const workspaceResponse = await adapter.getWorkspace();
  const workspace = await workspaceResponse.json();
  assert.equal(workspace.conversations[0].title, "Собеседник");
  assert.equal(workspace.conversations[0].memberRole, "owner");
  assert.deepEqual(workspace.messagesByConversation["chat-1"].map((message) => message.id), ["message-1", "message-2"]);
  assert.equal(workspace.messagesByConversation["chat-1"][0].sender.displayName, "Собеседник");
  assert.deepEqual(workspace.featureFlags, {
    calls:false, external_guests:true, voice_messages:true, video_messages:false, message_forwarding:false,
  });
  assert.ok(calls.every((call) => call.url.startsWith("/api/nest/")));
});

test("parallel 401 responses share one refresh and retry once", async (t) => {
  let refreshCalls = 0;
  let messageCalls = 0;
  const authorization = [];
  mockBrowser(t, async (url, init = {}) => {
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    if (url.endsWith("/auth/refresh")) {
      refreshCalls += 1;
      assert.equal(init.body, undefined);
      assert.equal(init.headers["x-dchat-bff"], "1");
      return Response.json({ user });
    }
    if (url.includes("/chats/chat-1/messages")) {
      messageCalls += 1;
      authorization.push(init.headers.authorization);
      if (messageCalls <= 2) {
        return Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
      }
      assert.equal(init.headers.authorization, undefined);
      return Response.json({ items: [], nextCursor: null });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const adapter = createBackendAdapter("nestjs", {
    organizationSlug: "preview-tenant",
  });
  await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });
  const responses = await Promise.all([
    adapter.getMessages("chat-1", null, 30),
    adapter.getMessages("chat-1", null, 30),
  ]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  assert.equal(refreshCalls, 1);
  assert.equal(messageCalls, 4);
  assert.ok(authorization.every(header => header === undefined));
});

function refreshLock(events) {
  return {
    async request(name, callback) {
      assert.equal(name, "dchat-nest-refresh");
      events.push("lock");
      try {
        return await callback();
      } finally {
        events.push("release");
      }
    },
  };
}

test("Web Locks: parallel 401s recheck once inside the lock and retry each request once", async t => {
  const events = [];
  const attempts = new Map();
  const locks = refreshLock(events);
  mockBrowser(t, async (url, init) => {
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.headers.authorization, undefined);
    if (url === "/api/nest/auth/me") {
      events.push("check");
      return new Response(null, { status: 401 });
    }
    if (url === "/api/nest/auth/refresh") {
      events.push("refresh");
      assert.equal(init.method, "POST");
      assert.equal(init.body, undefined);
      assert.equal(init.headers["x-dchat-bff"], "1");
      return Response.json({ user });
    }
    const chat = url.match(/^\/api\/nest\/chats\/(chat-[12])\/messages\?/u)?.[1];
    assert.ok(chat, url);
    const count = (attempts.get(chat) ?? 0) + 1;
    attempts.set(chat, count);
    events.push(count === 1 ? "read" : "retry");
    if (count === 1) return new Response(null, { status: 401 });
    return Response.json({ items: [], nextCursor: null });
  }, locks);
  const { createBackendAdapter } = await loadBackend();
  const api = createBackendAdapter("nestjs");
  const results = await Promise.all(["chat-1", "chat-2"].map(id => api.getMessages(id, null, 30)));
  assert.deepEqual(results.map(r => r.status), [200, 200]);
  assert.deepEqual([...attempts], [["chat-1", 2], ["chat-2", 2]]);
  assert.deepEqual(events, ["read", "read", "lock", "check", "refresh", "release", "retry", "retry"]);
});

test("Web Locks: another tab already renewed the session, retry only once", async t => {
  const events = [];
  mockBrowser(t, async url => {
    assert.equal(url, "/api/nest/auth/me");
    events.push("me");
    return events.length === 3 ? Response.json(user) : new Response(null, { status: 401 });
  }, refreshLock(events));
  const { createBackendAdapter } = await loadBackend();
  assert.equal(await createBackendAdapter("nestjs").getSession(), null);
  assert.deepEqual(events, ["me", "lock", "me", "release", "me"]);
});

for (const stage of ["check", "refresh"]) {
  for (const failure of ["offline", "503"]) {
    test(`Web Locks: ${failure} during ${stage} preserves the viewer and releases the lock`, async t => {
      const events = [];
      let failing = false;
      const storage = mockBrowser(t, async (url, init) => {
        if (!failing) {
          assert.equal(url, "/api/nest/auth/me");
          if (events.length) assert.equal(init.headers["x-dchat-viewer"], user.tenantId + ":" + user.id);
          return Response.json(user);
        }
        const action = url === "/api/nest/auth/refresh" ? "refresh" : events.length ? "check" : "read";
        assert.equal(url, "/api/nest/auth/" + (action === "refresh" ? "refresh" : "me"));
        events.push(action);
        if (action !== stage) return new Response(null, { status: 401 });
        if (failure === "offline") throw new TypeError("offline");
        return new Response(null, { status: 503 });
      }, refreshLock(events));
      const { createBackendAdapter } = await loadBackend();
      const api = createBackendAdapter("nestjs");
      await api.getSession();
      failing = true;
      await assert.rejects(api.getSession(), failure === "offline" ? /offline/u : /temporarily unavailable/u);
      assert.deepEqual(events, ["read", "lock", "check", ...(stage === "refresh" ? ["refresh"] : []), "release"]);
      failing = false;
      assert.equal((await api.getSession()).viewer.id, user.id);
      assert.equal(storage.size, 0);
    });
  }
}

test("refresh distinguishes transient failures from rejected sessions without browser storage", async (t) => {
  let refreshStatus = 503;
  const storage = mockBrowser(t, async (url) => {
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    if (url.endsWith("/auth/me")) return new Response(null, {status:401});
    if (url.endsWith("/auth/refresh")) {
      return Response.json({ code: "REFRESH_FAILED" }, { status: refreshStatus });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const options = {
    organizationSlug: "preview-tenant",
  };
  const adapter = createBackendAdapter("nestjs", options);
  await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });

  const afterReload = createBackendAdapter("nestjs", options);
  await assert.rejects(afterReload.getSession(), /temporarily unavailable/u);
  assert.equal(storage.size, 0);

  refreshStatus = 401;
  const afterRejectedRefresh = createBackendAdapter("nestjs", options);
  assert.equal(await afterRejectedRefresh.getSession(), null);
  assert.equal(storage.has("dchat:nestjs:refresh-token:v1"), false);
});

test("NestJS stops after one retry and surfaces network errors without logging out", async t => {
  let offline = true;
  let rotations = 0;
  let reads = 0;
  mockBrowser(t, async (url, init) => {
    assert.equal(init.credentials, "same-origin");
    if (url.endsWith("/auth/refresh")) {
      rotations++;
      if (offline) throw new TypeError("offline");
      return Response.json({ user });
    }
    assert.ok(url.endsWith("/auth/me"));
    reads++;
    return new Response(null, {status:401});
  });
  const { createBackendAdapter } = await loadBackend();
  const api = createBackendAdapter("nestjs");
  await assert.rejects(api.getSession(), /offline/);
  assert.deepEqual([reads, rotations], [1, 1]);
  offline = false;
  assert.equal(await api.getSession(), null);
  assert.deepEqual([reads, rotations], [3, 2]);
});

test("NestJS workspace exposes chat pagination and bounded initial history", async (t) => {
  const messageRequests = [];
  const chats = Array.from({ length: 7 }, (_, index) => ({
    id: `chat-${index + 1}`,
    type: "GROUP",
    title: `Чат ${index + 1} — 🚀`,
    avatarUrl: null,
    unreadCount: index,
    lastMessage: null,
    participants: [
      { userId: user.id, displayName: user.displayName, avatarUrl: null, role: "OWNER", canPost: true },
    ],
    crmLink: null,
    updatedAt: `2026-11-26T10:0${index}:00.000Z`,
  }));
  mockBrowser(t, async (url) => {
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    if (url.endsWith("/chats/page?limit=50")) {
      return Response.json({ items: chats, nextCursor: "chat-page-2" });
    }
    if (url === "/api/nest/feature-flags") return Response.json({
      external_guests:true, voice_messages:true, video_messages:false, message_forwarding:false,
    });
    if (url.endsWith("/pinned-conversations")) {
      return Response.json({ pinnedConversationIds: ["chat-7"] });
    }
    const messageMatch = url.match(/\/chats\/(chat-\d+)\/messages\?limit=30$/u);
    if (messageMatch) {
      messageRequests.push(messageMatch[1]);
      return Response.json({ items: [], nextCursor: null });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const adapter = createBackendAdapter("nestjs", {
    organizationSlug: "preview-tenant",
  });
  await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });
  const response = await adapter.getWorkspace();
  const workspace = await response.json();

  assert.equal(response.status, 200);
  assert.equal(workspace.conversations.length, 7);
  assert.equal(workspace.cursor, "chat-page-2");
  assert.deepEqual(workspace.conversationPage, {
    limit: 50,
    hasMore: true,
    cursor: "chat-page-2",
    previewMessageLimit: 30,
    memberPreviewLimit: 100,
    previewedConversationIds: ["chat-1", "chat-2", "chat-3", "chat-4", "chat-5", "chat-6"],
  });
  assert.deepEqual(messageRequests.sort(), ["chat-1", "chat-2", "chat-3", "chat-4", "chat-5", "chat-6"]);
  assert.deepEqual(Object.keys(workspace.messagesByConversation).sort(), chats.map((chat) => chat.id));
  assert.deepEqual(workspace.messagesByConversation["chat-7"], []);
  assert.deepEqual(workspace.pinnedConversationIds, ["chat-7"]);
});

test("NestJS message pages preserve cursor encoding and chronological order", async (t) => {
  const messageCalls = [];
  const olderCursor = "older / страница?&=";
  const message = (id, text, createdAt) => ({
    id,
    chatId: "chat-1",
    senderId: user.id,
    kind: "TEXT",
    text,
    replyToMessageId: null,
    forwardedFromMessageId: null,
    reactions: [],
    createdAt,
    editedAt: null,
    deletedAt: null,
  });
  mockBrowser(t, async (url) => {
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    if (url.includes("/chats/chat-1/messages")) {
      const parsed = new URL(url, "https://preview.test");
      messageCalls.push(parsed.searchParams.get("cursor"));
      if (!parsed.searchParams.has("cursor")) {
        assert.equal(parsed.searchParams.get("limit"), "2");
        return Response.json({
          items: [
            message("message-3", "Новейшее 🚀", "2026-11-26T10:03:00.000Z"),
            message("message-2", "Среднее", "2026-11-26T10:02:00.000Z"),
          ],
          nextCursor: olderCursor,
        });
      }
      assert.equal(parsed.searchParams.get("cursor"), olderCursor);
      assert.equal(parsed.searchParams.get("limit"), "1");
      return Response.json({
        items: [message("message-1", "Самое раннее", "2026-11-26T10:01:00.000Z")],
        nextCursor: null,
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const adapter = createBackendAdapter("nestjs", {
    organizationSlug: "preview-tenant",
  });
  await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });
  const latest = await (await adapter.getMessages("chat-1", null, 2)).json();
  const older = await (await adapter.getMessages("chat-1", latest.cursor, 1)).json();

  assert.deepEqual(latest.messages.map((item) => item.id), ["message-2", "message-3"]);
  assert.equal(latest.messages[1].body, "Новейшее 🚀");
  assert.equal(latest.cursor, olderCursor);
  assert.deepEqual(older.messages.map((item) => item.id), ["message-1"]);
  assert.equal(older.cursor, null);
  assert.deepEqual(messageCalls, [null, olderCursor]);
});

test("NestJS workspace hydrates missing pins and notification targets without stale chats", async (t) => {
  const detailRequests = [];
  const chat = (id, title) => ({
    id,
    type: "GROUP",
    title,
    avatarUrl: null,
    unreadCount: 0,
    lastMessage: null,
    participants: [
      { userId: user.id, displayName: user.displayName, avatarUrl: null, role: "OWNER", canPost: true },
    ],
    crmLink: null,
    updatedAt: "2026-11-27T08:00:00.000Z",
  });
  mockBrowser(t, async (url) => {
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    if (url.endsWith("/chats/page?limit=50")) {
      return Response.json({ items: [chat("chat-1", "Первая страница")], nextCursor: "page-2" });
    }
    if (url === "/api/nest/feature-flags") return Response.json({
      external_guests:true, voice_messages:true, video_messages:false, message_forwarding:false,
    });
    if (url.endsWith("/pinned-conversations")) {
      return Response.json({ pinnedConversationIds: ["chat-pinned", "chat-stale"] });
    }
    if (url.endsWith("/chats/chat-pinned")) {
      detailRequests.push("chat-pinned");
      return Response.json(chat("chat-pinned", "Закреплённый за пределами страницы"));
    }
    if (url.endsWith("/chats/chat-stale")) {
      detailRequests.push("chat-stale");
      return Response.json({ code: "FORBIDDEN" }, { status: 403 });
    }
    if (url.endsWith("/chats/chat-deep-link")) {
      detailRequests.push("chat-deep-link");
      return Response.json(chat("chat-deep-link", "Цель уведомления — 🚀"));
    }
    if (/\/chats\/(chat-1|chat-pinned|chat-deep-link)\/messages\?limit=30$/u.test(url)) {
      return Response.json({ items: [], nextCursor: null });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const adapter = createBackendAdapter("nestjs", {
    organizationSlug: "preview-tenant",
  });
  await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });
  const response = await adapter.getWorkspace(undefined, "chat-deep-link");
  const workspace = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(detailRequests.sort(), ["chat-deep-link", "chat-pinned", "chat-stale"]);
  assert.deepEqual(workspace.conversations.map((item) => item.id), ["chat-1", "chat-pinned", "chat-deep-link"]);
  assert.equal(workspace.conversations[2].title, "Цель уведомления — 🚀");
  assert.deepEqual(workspace.messagesByConversation["chat-pinned"], []);
  assert.deepEqual(workspace.messagesByConversation["chat-deep-link"], []);
  assert.equal(workspace.messagesByConversation["chat-stale"], undefined);
  assert.deepEqual(workspace.conversationPage.previewedConversationIds, ["chat-1", "chat-pinned", "chat-deep-link"]);
  assert.equal(workspace.cursor, "page-2");
});

test("NestJS conversation pages preserve cursors and UI deduplicates loaded chats", async (t) => {
  mockBrowser(t, async (url) => {
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    const parsed = new URL(url, "https://preview.test");
    if (parsed.pathname === "/api/nest/chats/page") {
      assert.equal(parsed.searchParams.get("limit"), "50");
      assert.equal(parsed.searchParams.get("cursor"), "cursor / 🚀");
      return Response.json({
        items: [{
          id: "chat-page-2",
          type: "GROUP",
          title: "Вторая страница — ✅",
          avatarUrl: null,
          unreadCount: 2,
          lastMessage: null,
          participants: [
            { userId: user.id, displayName: user.displayName, avatarUrl: null, role: "OWNER", canPost: true },
          ],
          crmLink: null,
          updatedAt: "2026-11-27T09:00:00.000Z",
        }],
        nextCursor: null,
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const adapter = createBackendAdapter("nestjs", {
    organizationSlug: "preview-tenant",
  });
  await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });
  assert.ok(adapter.getConversationPage);
  const response = await adapter.getConversationPage("cursor / 🚀", 50);
  const page = await response.json();

  assert.equal(response.status, 200);
  assert.equal(page.cursor, null);
  assert.equal(page.conversations.length, 1);
  assert.equal(page.conversations[0].id, "chat-page-2");
  assert.equal(page.conversations[0].title, "Вторая страница — ✅");
  assert.equal(page.conversations[0].unreadCount, 2);
  assert.equal(page.conversations[0].members[0].conversationRole, "owner");

  const shell = await source("app/DChatShell.tsx");
  assert.match(shell, /getConversationPage\(conversationCursor, 50\)/u);
  assert.match(shell, /if \(!byId\.has\(conversation\.id\)\) byId\.set\(conversation\.id, conversation\)/u);
  assert.match(shell, /setConversationCursor\(payload\.cursor\)/u);
  assert.match(shell, /className="conversation-load-more"/u);
  assert.match(shell, /"Не удалось загрузить ещё чаты"/u);
});

test("NestJS text messages reuse clientMessageId and keep unsupported mutations disabled", async (t) => {
  const bodies = [];
  mockBrowser(t, async (url, init = {}) => {
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    if (url.endsWith("/chats/chat-1/messages") && init.method === "POST") {
      const body = JSON.parse(init.body);
      bodies.push(body);
      return Response.json({
        id: "message-1",
        chatId: "chat-1",
        senderId: user.id,
        kind: "TEXT",
        text: body.text,
        replyToMessageId: body.replyToMessageId ?? null,
        forwardedFromMessageId: null,
        reactions: [],
        createdAt: "2026-11-27T10:00:00.000Z",
        editedAt: null,
        deletedAt: null,
      }, { status: bodies.length === 1 ? 201 : 200 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const adapter = createBackendAdapter("nestjs", {
    organizationSlug: "preview-tenant",
  });
  await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });
  assert.ok(adapter.sendMessage);
  const input = {
    text: "Проверка отправки — ✅ 🚀",
    clientNonce: "7e53d110-e2f4-4e4f-b495-f21fb6f53640",
    replyToId: "17b2e3ad-91c2-4b7e-b47c-df559f8a4e12",
  };
  const first = await (await adapter.sendMessage("chat-1", input)).json();
  const replay = await (await adapter.sendMessage("chat-1", input)).json();

  assert.deepEqual(bodies, [
    {
      text: input.text,
      clientMessageId: input.clientNonce,
      replyToMessageId: input.replyToId,
    },
    {
      text: input.text,
      clientMessageId: input.clientNonce,
      replyToMessageId: input.replyToId,
    },
  ]);
  assert.equal(first.message.id, "message-1");
  assert.equal(replay.message.id, first.message.id);
  assert.equal(first.message.body, input.text);
  assert.equal(first.message.sender.displayName, user.displayName);
  assert.equal(first.message.deliveryStatus, "sent");
  assert.equal(first.outboxEventId, null);
  assert.equal(createBackendAdapter("edge").sendMessage, undefined);

  const shell = await source("app/DChatShell.tsx");
  assert.match(shell, /backendAdapter\.sendMessage\(conversationId, \{ text, clientNonce, replyToId \}\)/u);
  assert.match(shell, /\(!readOnly \|\| Boolean\(backendAdapter\.sendMessage\)\)/u);
  assert.match(shell, /mediaUnavailable \|\| attachmentUploading/u);
  assert.match(shell, /type="file"\s+disabled=\{mediaUnavailable\}/u);
  assert.match(shell, /overrideText !== undefined \|\| \(pendingAttachment && mediaUnavailable\)/u);
  assert.match(shell, /if \(mediaUnavailable\) return;/u);
});

test("NestJS read receipts use BFF JSON and retain the guarded Edge fallback", async (t) => {
  const calls = [];
  const conversationId = "a2a4867d-f211-4f6f-b95c-e308bdc7a52d";
  const messageId = "1ca0e9b2-ef70-4e30-a27f-e69f54a1b537";
  mockBrowser(t, async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    if (url.endsWith(`/chats/${conversationId}/read`)) {
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const adapter = createBackendAdapter("nestjs", {
    organizationSlug: "preview-tenant",
  });
  await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });
  assert.ok(adapter.markMessageRead);
  const response = await adapter.markMessageRead(conversationId, messageId);
  const readCall = calls.find((call) => call.url.endsWith("/read"));

  assert.equal(response.status, 204);
  assert.equal(readCall.url, `/api/nest/chats/${conversationId}/read`);
  assert.equal(readCall.init.method, "POST");
  assert.equal(readCall.init.credentials, "same-origin");
  assert.equal(readCall.init.headers.authorization, undefined);
  assert.equal(readCall.init.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(readCall.init.body), { messageId });
  assert.equal(createBackendAdapter("edge").markMessageRead, undefined);

  const shell = await source("app/DChatShell.tsx");
  assert.match(shell, /if \(readOnly && !backendAdapter\.markMessageRead\) return;/u);
  assert.match(shell, /backendAdapter\.markMessageRead\(conversationId, messageId\)/u);
  assert.match(shell, /\/api\/conversations\/\$\{encodeURIComponent\(conversationId\)\}\/read/u);
  assert.match(shell, /\[backendAdapter, confirmRead, readOnly\]/u);
});

test("NestJS replies preserve their quote after sending and reloading history", async (t) => {
  const targetId = "0c4a2f0d-f541-4f9b-b59f-8ef7f92553ce";
  const replyId = "b0e7e21d-1f6a-45cc-bff0-923d09e0b210";
  const targetText = "Исходное сообщение — ✅";
  const replyText = "Ответ через NestJS — 📨";
  const replyPayload = () => ({
    id: replyId,
    chatId: "chat-1",
    senderId: user.id,
    kind: "TEXT",
    text: replyText,
    replyToMessageId: targetId,
    replyTo: {
      id: targetId,
      senderId: user.id,
      kind: "TEXT",
      text: targetText,
      deletedAt: null,
    },
    forwardedFromMessageId: null,
    reactions: [],
    createdAt: "2026-11-27T11:00:00.000Z",
    editedAt: null,
    deletedAt: null,
  });
  const bodies = [];
  mockBrowser(t, async (url, init = {}) => {
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    if (url.endsWith("/chats/chat-1/messages") && init.method === "POST") {
      bodies.push(JSON.parse(init.body));
      return Response.json(replyPayload(), { status: 201 });
    }
    if (url.endsWith("/chats/chat-1/messages?limit=30")) {
      return Response.json({ items: [replyPayload()], nextCursor: null });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const adapter = createBackendAdapter("nestjs", {
    organizationSlug: "preview-tenant",
  });
  await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });
  const clientNonce = "b1a4dc88-96f2-4b0c-b59c-47c37984c838";
  const sent = await (await adapter.sendMessage("chat-1", {
    text: replyText,
    clientNonce,
    replyToId: targetId,
  })).json();
  const history = await (await adapter.getMessages("chat-1", null, 30)).json();

  assert.deepEqual(bodies, [{
    text: replyText,
    clientMessageId: clientNonce,
    replyToMessageId: targetId,
  }]);
  for (const message of [sent.message, history.messages[0]]) {
    assert.equal(message.replyTo.id, targetId);
    assert.equal(message.replyTo.body, targetText);
    assert.equal(message.replyTo.sender.displayName, user.displayName);
    assert.equal(message.body, replyText);
  }

  const shell = await source("app/DChatShell.tsx");
  assert.match(shell, /if \(readOnly && !backendAdapter\.sendMessage\) return;/u);
  assert.match(shell, /\(!readOnly \|\| Boolean\(backendAdapter\.sendMessage\)\)/u);
  assert.match(shell, /\{\(!readOnly \|\| Boolean\(backendAdapter\.sendMessage\)\) && \(\s*<button[\s\S]*?<Forward size=\{17\} \/>/u);
});

test("NestJS reactions use BFF nonce and retain the guarded Edge fallback", async (t) => {
  const conversationId = "a2a4867d-f211-4f6f-b95c-e308bdc7a52d";
  const messageId = "1ca0e9b2-ef70-4e30-a27f-e69f54a1b537";
  const calls = [];
  let reactionCalls = 0;
  mockBrowser(t, async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    if (url.endsWith(`/conversations/${conversationId}/messages/${messageId}/reactions`)) {
      reactionCalls += 1;
      const deduplicated = reactionCalls > 1;
      return Response.json({
        conversationId,
        messageId,
        reactions: [{ emoji: "🔥", count: 2, mine: true }],
        changed: !deduplicated,
        active: true,
        deduplicated,
        outboxEventId: "event-1",
      }, { status: deduplicated ? 200 : 201 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const adapter = createBackendAdapter("nestjs", {
    organizationSlug: "preview-tenant",
  });
  await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });
  assert.ok(adapter.toggleReaction);
  const input = { emoji: "🔥", clientNonce: "0b3efbb2-83a1-4e5f-a1f3-88d5f47e9e5b" };
  const first = await adapter.toggleReaction(conversationId, messageId, input);
  const replay = await adapter.toggleReaction(conversationId, messageId, input);
  const reactionRequests = calls.filter((call) => call.url.endsWith("/reactions"));

  assert.equal(first.status, 201);
  assert.equal(replay.status, 200);
  assert.equal(reactionCalls, 2);
  assert.deepEqual(reactionRequests.map((call) => JSON.parse(call.init.body)), [input, input]);
  for (const call of reactionRequests) {
    assert.equal(call.url, `/api/nest/conversations/${conversationId}/messages/${messageId}/reactions`);
    assert.equal(call.init.method, "POST");
    assert.equal(call.init.credentials, "same-origin");
    assert.equal(call.init.headers.authorization, undefined);
    assert.equal(call.init.headers["content-type"], "application/json");
  }
  assert.deepEqual((await first.json()).reactions, [{ emoji: "🔥", count: 2, mine: true }]);
  assert.equal((await replay.json()).deduplicated, true);
  assert.equal(createBackendAdapter("edge").toggleReaction, undefined);

  const shell = await source("app/DChatShell.tsx");
  assert.match(shell, /if \(readOnly && !backendAdapter\.toggleReaction\) return;/u);
  assert.match(shell, /backendAdapter\.toggleReaction\(conversationId, messageId, \{ emoji, clientNonce \}\)/u);
  assert.match(shell, /body: JSON\.stringify\(\{ emoji, clientNonce \}\)/u);
  assert.match(shell, /disabled=\{readOnly && !backendAdapter\.toggleReaction\}/u);
});


test("NestJS text forwarding preserves the source and guarded Edge fallback", async (t) => {
  const sourceId = "a1ac7066-91d2-4bb3-b9e9-549568840f62";
  const forwardedId = "0a682f37-bbc4-4a1f-a274-e29ed22b25f6";
  const clientNonce = "a69a62f4-e80b-48f7-8f08-184ca45651e4";
  const sourceText = "Исходный текст для пересылки — ✅ 🚀";
  const forwardPayload = () => ({
    id: forwardedId,
    chatId: "chat-1",
    senderId: user.id,
    kind: "TEXT",
    text: sourceText,
    replyToMessageId: null,
    forwardedFromMessageId: sourceId,
    reactions: [],
    createdAt: "2026-11-27T15:00:00.000Z",
    editedAt: null,
    deletedAt: null,
  });
  const calls = [];
  const bodies = [];
  mockBrowser(t, async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    if (url.endsWith("/chats/chat-1/messages") && init.method === "POST") {
      bodies.push(JSON.parse(init.body));
      return Response.json(forwardPayload(), { status: 201 });
    }
    if (url.endsWith("/chats/chat-1/messages?limit=30")) {
      return Response.json({ items: [forwardPayload()], nextCursor: null });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const adapter = createBackendAdapter("nestjs", {
    organizationSlug: "preview-tenant",
  });
  await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });
  const input = { text: sourceText, clientNonce, forwardedFromId: sourceId };
  const sent = await (await adapter.sendMessage("chat-1", input)).json();
  const replay = await (await adapter.sendMessage("chat-1", input)).json();
  const history = await (await adapter.getMessages("chat-1", null, 30)).json();

  assert.deepEqual(bodies, [
    { text: sourceText, clientMessageId: clientNonce, forwardedFromMessageId: sourceId },
    { text: sourceText, clientMessageId: clientNonce, forwardedFromMessageId: sourceId },
  ]);
  for (const call of calls.filter((item) => item.init.method === "POST" && item.url.endsWith("/messages"))) {
    assert.equal(call.url, "/api/nest/chats/chat-1/messages");
    assert.equal(call.init.credentials, "same-origin");
    assert.equal(call.init.headers.authorization, undefined);
    assert.equal(call.init.headers["content-type"], "application/json");
  }
  assert.equal(sent.message.id, forwardedId);
  assert.equal(replay.message.id, forwardedId);
  assert.equal(sent.message.forwardedFromId, sourceId);
  assert.equal(history.messages[0].forwardedFromId, sourceId);
  assert.equal(history.messages[0].body, sourceText);
  assert.equal(createBackendAdapter("edge").sendMessage, undefined);

  const backend = await source("app/backend.ts");
  const shell = await source("app/DChatShell.tsx");
  assert.match(backend, /message_forwarding: flags\.message_forwarding/u);
  assert.doesNotMatch(backend, /message_forwarding: true/u);
  assert.match(shell, /backendAdapter\.sendMessage\(conversation\.id, \{\s*text: sourceMessage\.text,\s*clientNonce,\s*forwardedFromId: sourceMessage\.id,\s*copyMedia: sourceMessage\.media \|\| sourceMessage\.attachment \? true : undefined,\s*\}\)/u);
  assert.match(shell, /forwardedFromId: sourceMessage\.id,\s*clientNonce/u);
  assert.match(shell, /readOnly && \(message\.sticker \|\| \(!backendAdapter\.mediaRequest && \(message\.media \|\| message\.attachment\)\)\)/u);
});

test("NestJS message reports use BFF nonce and retain the guarded Edge fallback", async (t) => {
  const messageId = "47d6b46c-2f6b-4bd0-9f53-d2df51b0c18d";
  const clientNonce = "09c8285f-25ed-4ff0-9a4d-cf8d039f201f";
  const input = {
    reason: "data_leak",
    details: "Проверка жалобы NestJS — ⚠️",
    clientNonce,
  };
  const calls = [];
  let reportCalls = 0;
  mockBrowser(t, async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/auth/login")) {
      return Response.json({ user });
    }
    if (url.endsWith(`/messages/${messageId}/report`)) {
      reportCalls += 1;
      const deduplicated = reportCalls > 1;
      return Response.json({
        report: {
          id: `report_${messageId}`,
          conversationId: "chat-1",
          messageId,
          reporterId: user.id,
          reason: input.reason,
          details: input.details,
          status: "open",
          resolution: null,
          reviewedBy: null,
          resolvedAt: null,
          clientNonce,
          createdAt: "2026-11-27T17:00:00.000Z",
          updatedAt: "2026-11-27T17:00:00.000Z",
        },
        deduplicated,
      }, { status: deduplicated ? 200 : 201 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const { createBackendAdapter } = await loadBackend();
  const adapter = createBackendAdapter("nestjs", {
    organizationSlug: "preview-tenant",
  });
  await adapter.login({ email: user.email, password: "password-1", clientNonce: "unused-by-nest" });
  assert.ok(adapter.reportMessage);
  const created = await adapter.reportMessage(messageId, input);
  const replay = await adapter.reportMessage(messageId, input);
  const reportRequests = calls.filter((call) => call.url.endsWith("/report"));

  assert.equal(created.status, 201);
  assert.equal(replay.status, 200);
  assert.equal((await created.json()).deduplicated, false);
  assert.equal((await replay.json()).deduplicated, true);
  assert.deepEqual(reportRequests.map((call) => JSON.parse(call.init.body)), [input, input]);
  for (const call of reportRequests) {
    assert.equal(call.url, `/api/nest/messages/${messageId}/report`);
    assert.equal(call.init.method, "POST");
    assert.equal(call.init.credentials, "same-origin");
    assert.equal(call.init.headers.authorization, undefined);
    assert.equal(call.init.headers["content-type"], "application/json");
  }
  assert.equal(createBackendAdapter("edge").reportMessage, undefined);

  const shell = await source("app/DChatShell.tsx");
  assert.match(shell, /backendAdapter\.reportMessage\(reportingMessage\.id, \{\s*reason: reportReason,\s*details: reportDetails\.trim\(\) \|\| undefined,\s*clientNonce,\s*\}\)/u);
  assert.match(shell, /body: JSON\.stringify\(\{\s*reason: reportReason,\s*details: reportDetails\.trim\(\) \|\| undefined,\s*clientNonce,\s*\}\)/u);
  assert.match(shell, /\{\(!readOnly \|\| Boolean\(backendAdapter\.reportMessage\)\)\s*&&\s*!activeMenuMessage\.own/u);
});

test("NestJS replaces ordered personal pins and clears them over authenticated PUT", async (t) => {
  const { createBackendAdapter } = await loadBackend();
  const ids = Array.from({ length: 8 }, () => crypto.randomUUID());
  const sent = [];
  mockBrowser(t, async (url, init) => {
    if (url.endsWith("/auth/login")) return Response.json({ user });
    assert.equal(url, "/api/nest/pinned-conversations");
    assert.equal(init.method, "PUT");
    assert.equal(init.headers.authorization, undefined);
    assert.equal(init.credentials, "same-origin");
    const { conversationIds } = JSON.parse(init.body);
    sent.push(conversationIds);
    return Response.json({ pinnedConversationIds: conversationIds });
  });
  const api = createBackendAdapter("nestjs", { organizationSlug: "team" });
  await api.login({ email: user.email, password: "example", clientNonce: "test" });
  const changes = [ids, ids.toReversed(), []];
  for (const conversationIds of changes) {
    const response = await api.replacePinnedConversations(conversationIds);
    assert.deepEqual(await response.json(), { pinnedConversationIds: conversationIds });
  }
  assert.deepEqual(sent, changes);
  const shell = await source("app/DChatShell.tsx");
  assert.match(shell, /await backendAdapter\.replacePinnedConversations\(normalizedIds\)/u);
});

test("chat notification reads and mute patches use the selected backend", async (t) => {
  const { createBackendAdapter } = await loadBackend();
  const id = crypto.randomUUID();
  const calls = [];
  mockBrowser(t, async (url, init) => {
    if (url.endsWith("/auth/login")) return Response.json({ user });
    calls.push({ url, init });
    return Response.json({ preferences: { mode: "mentions", mutedUntil: null } });
  });
  for (const kind of ["edge", "nestjs"]) {
    const api = createBackendAdapter(kind, { organizationSlug: "sample" });
    if (kind === "nestjs") await api.login({ email: user.email, password: "example" });
    const signal = new AbortController().signal;
    await api.getChatNotifications(id, signal);
    await api.setChatMuted(id, true);
    await api.setChatMuted(id, false);
    const prefix = kind === "edge" ? "/api" : "/api/nest";
    for (const { url, init } of calls) {
      assert.equal(url, `${prefix}/conversations/${id}/notification-preferences`);
      assert.equal(init.credentials, "same-origin");
      if (kind === "nestjs") assert.equal(init.headers.authorization, undefined);
    }
    assert.equal(calls[0].init.signal, signal);
    assert.deepEqual(calls.slice(1).map(({init}) => [init.method, JSON.parse(init.body)]), [
      ["PATCH", { mode: "muted", mutedUntil: null }],
      ["PATCH", { mode: "all", mutedUntil: null }],
    ]);
    calls.length = 0;
  }
});

test("global settings send only changed booleans to the selected API", async (t) => {
  const { createBackendAdapter } = await loadBackend();
  const requests = [];
  mockBrowser(t, async (url, init) => {
    if (url.endsWith("/auth/login")) return Response.json({ user });
    requests.push({ url, init });
    return Response.json({ preferences: {} });
  });
  for (const kind of ["edge", "nestjs"]) {
    const api = createBackendAdapter(kind, { organizationSlug: "sample" });
    if (kind === "nestjs") await api.login({ email: user.email, password: "example" });
    const signal = new AbortController().signal;
    await api.getNotificationPreferences(signal);
    assert.equal(requests[0].init.signal, signal);
    const patch = { soundEnabled: false, showPreviews: true };
    await api.updateNotificationPreferences(patch);
    const path = kind === "edge" ? "/api" : "/api/nest";
    assert.deepEqual(requests.map(({ url }) => url), Array(2).fill(path + "/notifications/preferences"));
    assert.equal(requests[1].init.method, "PATCH");
    assert.deepEqual(JSON.parse(requests[1].init.body), patch);
    assert.equal(requests[1].init.credentials, "same-origin");
    requests.length = 0;
  }
});

test("NestJS topic preserves sender and Unicode, maps kind and removes without a body", async (t) => {
  const { createBackendAdapter } = await loadBackend();
  const id = crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const pin = { id: messageId, kind: "TEXT", body: "Тема 🌎", sender: { displayName: "Ли" } };
  const methods = [];
  mockBrowser(t, async (url, init) => {
    if (url.endsWith("/auth/login")) return Response.json({ user });
    assert.equal(url, `/api/nest/conversations/${id}/pin`);
    assert.equal(init.headers.authorization, undefined);
    methods.push(init.method ?? "GET");
    if (init.method === "PUT") assert.deepEqual(JSON.parse(init.body), { messageId });
    else assert.equal(init.body, undefined);
    return Response.json({ conversationId: id, pin: init.method === "DELETE" ? null : pin });
  });
  const api = createBackendAdapter("nestjs", { organizationSlug: "sample" });
  await api.login({ email: user.email, password: "example" });
  const saved = await api.setTopic(id, messageId);
  const loaded = await api.getTopic(id, new AbortController().signal);
  for (const result of [saved, loaded]) {
    assert.deepEqual((await result.json()).pin, { ...pin, kind: "text" });
  }
  assert.equal((await (await api.setTopic(id, null)).json()).pin, null);
  assert.deepEqual(methods, ["PUT", "GET", "DELETE"]);
});

test("NestJS sends a partial profile via BFF without credentials in the body", async t => {
  const { createBackendAdapter } = await loadBackend();
  const patch = { bio: null, statusText: crypto.randomUUID() };
  mockBrowser(t, async (url, init) => {
    if (url.endsWith("/auth/login")) return Response.json({ user });
    assert.equal(url, "/api/nest/profile");
    assert.equal(init.method, "PATCH");
    assert.deepEqual(JSON.parse(init.body), patch);
    return Response.json({ ...user, ...patch });
  });
  const api = createBackendAdapter("nestjs", { organizationSlug: "sample" });
  await api.login({ email: user.email, password: "example" });
  assert.equal((await api.updateProfile(patch)).statusText, patch.statusText);
});

test("NestJS profile updates only displayName and propagates save errors", async (t) => {
  const { createBackendAdapter } = await loadBackend();
  const next = "Саша 李 " + crypto.randomUUID().slice(0, 6);
  mockBrowser(t, async (url, init) => {
    if (url.endsWith("/auth/login")) return Response.json({ user });
    assert.equal(url, "/api/nest/profile");
    assert.equal(init.headers.authorization, undefined);
    if (init.method !== "PATCH") return Response.json({ ...user, avatarUrl: null });
    if (JSON.parse(init.body).displayName === "x") return new Response(null, { status: 400 });
    assert.deepEqual(JSON.parse(init.body), { displayName: next });
    return Response.json({ ...user, displayName: next, avatarUrl: null });
  });
  const api = createBackendAdapter("nestjs", { organizationSlug: "sample" });
  await api.login({ email: user.email, password: "example" });
  assert.equal((await api.getBasicProfile(new AbortController().signal)).email, user.email);
  assert.equal((await api.updateDisplayName(next)).displayName, next);
  await assert.rejects(api.updateDisplayName("x"), /сохранить имя/u);
});

test("NestJS directory, contacts and membership mutations keep native paths and chat ids", async (t) => {
  const { createBackendAdapter } = await loadBackend();
  const id = crypto.randomUUID();
  const other = crypto.randomUUID();
  const nonce = crypto.randomUUID();
  const chat = { id, title: "Тест 😁", type: "GROUP", participants: [
    { userId: user.id, role: "OWNER", canPost: true, displayName: user.displayName },
  ] };
  const requests = [];
  mockBrowser(t, async (url, init) => {
    if (url.endsWith("/auth/login")) return Response.json({ user });
    assert.equal(init.headers.authorization, undefined);
    assert.equal(init.credentials, "same-origin");
    requests.push([url.slice("/api/nest".length), init.method ?? "GET", init.body && JSON.parse(init.body)]);
    return Response.json({ chat });
  });
  const api = createBackendAdapter("nestjs", { organizationSlug: "sample" });
  await api.login({ email: user.email, password: "example" });
  const signal = new AbortController().signal;
  await api.searchUsers("李 & %", 20, signal);
  await api.getContacts(signal);
  await api.setContact(other, true);
  await api.setContact(other, false);
  const created = await api.createChat(chat.title, "GROUP", [], nonce);
  assert.equal((await created.json()).conversation.memberRole, "owner");
  const added = await api.addMember(id, other);
  assert.equal((await added.json()).conversation.id, id);
  const removed = await api.removeMember(id, other);
  assert.equal((await removed.json()).conversation.kind, "group");
  await api.deleteChat(id);
  assert.deepEqual(requests, [
    ["/users/search?q=%E6%9D%8E%20%26%20%25&limit=20", "GET", undefined],
    ["/contacts?limit=100", "GET", undefined],
    ["/contacts", "POST", { userId: other }],
    [`/contacts?userId=${other}`, "DELETE", undefined],
    ["/chats", "POST", { title: chat.title, type: "GROUP", memberIds: [], clientNonce: nonce }],
    [`/chats/${id}/members`, "POST", { userId: other }],
    [`/chats/${id}/members/${other}`, "DELETE", undefined],
    [`/chats/${id}`, "DELETE", undefined],
  ]);
});

test("NestJS registration waits for email verification and scopes invites to the selected chat", async (t) => {
  const { createBackendAdapter } = await loadBackend();
  const id = crypto.randomUUID();
  const challenge = crypto.randomUUID();
  const values = mockBrowser(t, async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(init.credentials, "same-origin");
    if (url.endsWith("/auth/register")) {
      assert.equal(body.organizationSlug, "sample");
      return Response.json({ verification: { challenge } }, { status: 202 });
    }
    if (url.endsWith("/auth/verify-email")) {
      assert.deepEqual(body, { challenge, code: "01234567" });
      return Response.json({ user });
    }
    assert.equal(init.headers.authorization, undefined);
    if (url.endsWith("/invitations/accept")) {
      assert.equal(body.mode, "existing");
      return Response.json({ user });
    }
    assert.equal(url, "/api/nest/invitations");
    assert.deepEqual(body, { email: user.email, chatId: id, expiresInHours: 72 });
    return Response.json({ invitation: { id } });
  });
  const api = createBackendAdapter("nestjs", { organizationSlug: "sample", registrationAvailable: true });
  assert.equal((await api.register({ email: user.email, clientNonce: id })).status, 202);
  assert.equal(values.size, 0);
  const verified = await api.verifyEmail(challenge, "01234567");
  assert.equal((await verified.json()).viewer.id, user.id);
  await api.issueInvitation(user.email, id);
  const accepted = await api.acceptInvitation({ mode: "existing", clientNonce: id, token: "fixture" });
  assert.equal((await accepted.json()).tokens, undefined);
  assert.equal(values.size, 0);
  assert.equal((await createBackendAdapter("nestjs").register({})).status, 503);
});

test("admin preview preserves native roles, pagination and HTTP failures and rejects unrelated routes", async (t) => {
  const { createBackendAdapter } = await loadBackend();
  const id = crypto.randomUUID();
  const sent = [];
  mockBrowser(t, async (url, init) => {
    if (url.endsWith("/auth/login")) return Response.json({ user });
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.headers.authorization, undefined);
    sent.push(url);
    if (init.body) {
      assert.deepEqual(JSON.parse(init.body), { roles: ["EMPLOYEE", "SUPPORT"] });
      assert.equal(init.headers["content-type"], "application/json");
      return new Response(null, { status: 403 });
    }
    return Response.json({ entries: [], cursor: null });
  });
  const api = createBackendAdapter("nestjs", { organizationSlug: "sample" });
  await api.login({ email: user.email, password: "example" });
  await api.admin("/admin/audit?cursor=a%2Bb");
  await api.admin("/admin/reports/report_" + id);
  assert.throws(() => api.admin("/admin/users/report_" + id), /Unsupported/);
  const response = await api.admin("/admin/users/" + id, {
    method: "PATCH", body: JSON.stringify({ roles: ["EMPLOYEE", "SUPPORT"] }),
  });
  assert.equal(response.status, 403);
  await api.admin("/admin/overview");
  await api.admin("/admin/chats");
  await api.admin("/admin/chats?type=GROUP&q=test&limit=1&scope=INTERNAL");
  for (const init of [{method:"PATCH"},{body:""}]) assert.throws(()=>api.admin("/admin/chats",init),/Unsupported/);
  for (const path of ["/admin/chats/"+id,"/admin/chats?tenantId=x","/admin/chats?q=a&q=b","/admin/chats?limit=0","/admin/overview/users","/admin/overview?limit=1"]) {
    assert.throws(() => api.admin(path), /Unsupported/);
  }
  assert.throws(() => api.admin("/admin/overview",{method:"POST"}), /Unsupported/);
  assert.deepEqual(sent, [
    "/api/nest/admin/audit?cursor=a%2Bb",
    "/api/nest/admin/reports/report_" + id,
    "/api/nest/admin/users/" + id,
    "/api/nest/admin/overview",
    "/api/nest/admin/chats",
    "/api/nest/admin/chats?type=GROUP&q=test&limit=1&scope=INTERNAL",
  ]);
});

test("approval uses authenticated admin adapter, queue filter and explicit PATCH", async t => {
  const {createBackendAdapter} = await loadBackend();
  const id = crypto.randomUUID();
  const paths = [];
  mockBrowser(t, async (url, init) => {
    if (url.endsWith("/auth/login")) return Response.json({user});
    paths.push(url);
    if (init.method === "PATCH") {
      assert.equal(init.headers["x-dchat-bff"], "1");
      assert.deepEqual(JSON.parse(init.body), {approve:"oauth"});
      return Response.json({user:{id,status:"ACTIVE"}});
    }
    return Response.json({users:[],cursor:null});
  });
  const api = createBackendAdapter("nestjs", {organizationSlug:"sample"});
  await api.login({email:user.email,password:"example"});
  await api.admin("/admin/users?approval=pending&limit=1");
  await api.admin("/admin/users/"+id,{method:"PATCH",body:JSON.stringify({approve:"oauth"})});
  assert.deepEqual(paths,["/api/nest/admin/users?approval=pending&limit=1","/api/nest/admin/users/"+id]);
});

test("preview media sends purpose before file and uses the private adapter for recording and attachment", async t => {
  const {createBackendAdapter} = await loadBackend();
  const id = crypto.randomUUID();
  const mediaId = crypto.randomUUID();
  const nonce = crypto.randomUUID();
  const media = {id:mediaId,url:"/api/v1/media/"+mediaId,purpose:"video-message"};
  mockBrowser(t, async (url, init) => {
    if (url.endsWith("/auth/login")) return Response.json({user});
    assert.equal(init.headers.authorization,undefined);
    assert.equal(init.credentials,"same-origin");
    if (url.endsWith("/media")) {
      assert.deepEqual([...init.body.keys()],["purpose","durationMs","file"]);
      assert.equal(init.body.get("file").name,"ролик.webm");
      return Response.json({upload:{...media,scanStatus:"PENDING"}},{status:202});
    }
    if (url.endsWith("/messages")) {
      assert.deepEqual(JSON.parse(init.body),{clientMessageId:nonce,kind:"VIDEO",mediaId,text:""});
      return Response.json({id:crypto.randomUUID(),chatId:id,senderId:user.id,kind:"VIDEO",media});
    }
    if (url.endsWith("/"+mediaId+"/scan-status")) return Response.json({mediaId,scanStatus:"CLEAN",terminal:true});
    assert.equal(url,"/api/nest/media/"+mediaId);
    return new Response("video");
  });
  const api=createBackendAdapter("nestjs",{organizationSlug:"sample"});
  await api.login({email:user.email,password:"example"});
  const form=new FormData();
  form.set("file",new Blob(["video"]),"ролик.webm");
  form.set("purpose","video-message");
  form.set("durationMs","345");
  await api.mediaRequest("/api/conversations/"+id+"/media",{method:"POST",body:form});
  const result=await (await api.sendMessage(id,{clientNonce:nonce,kind:"video",mediaId,text:""})).json();
  assert.equal(result.message.kind,"video");
  assert.deepEqual(result.message.media,media);
  assert.equal(await (await api.mediaRequest(media.url)).text(),"video");
  assert.throws(()=>api.mediaRequest("https://example.test/api/media/"+mediaId),/Unsupported/);
  assert.equal(createBackendAdapter("edge").mediaRequest,undefined);
});

for (const unavailable of ["google", "github"]) {
  test("NestJS isolates availability failure of " + unavailable, async (t) => {
    const target = "https://github.com/login/oauth/authorize?state=sample";
    mockBrowser(t, async (url, init) => {
      if (url === "/api/nest/auth/oauth/" + unavailable + "/availability") throw Error("offline");
      if (url.endsWith("/availability")) return Response.json({ available: true });
      assert.equal(url, "/api/nest/auth/oauth/github/start?returnTo=%2F");
      assert.equal(init.method, "POST");
      assert.equal(init.headers["x-dchat-bff"], "1");
      return Response.json({ authorization: target });
    });
    const { createBackendAdapter } = await loadBackend();
    const api = createBackendAdapter("nestjs", { organizationSlug: "preview" });
    const { providers } = await (await api.getProviders()).json();
    assert.equal(providers.local, true);
    assert.equal(providers.github, unavailable !== "github");
    assert.equal(providers.google, unavailable !== "google");
    if (providers.github) {
      let visited;
      window.location = { assign: (value) => { visited = value; } };
      await api.startGitHub();
      assert.equal(visited, target);
    }
  });
}
test("CLIENT adapter sends no role or scope and retains native external scope",async t=>{
  const { createBackendAdapter }=await loadBackend();
  const id=crypto.randomUUID(),clientNonce=crypto.randomUUID(),title="Клиент 👋";
  mockBrowser(t,async(url,init)=>{
    assert.equal(url,"/api/nest/chats");
    assert.equal(init.headers["x-dchat-bff"],"1");
    assert.deepEqual(JSON.parse(init.body),{title,type:"CLIENT",memberIds:[],clientNonce});
    return Response.json({chat:{id,type:"CLIENT",scope:"EXTERNAL",title,participants:[]}});
  });
  const api=createBackendAdapter("nestjs",{organizationSlug:"sample"});
  const {conversation}=await (await api.createChat(title,"CLIENT",[],clientNonce)).json();
  assert.equal(conversation.scope,"EXTERNAL");
  assert.equal(conversation.kind,"customer");
  for(const field of ["securityLevel","roomType","accountType"]) assert.ok(!(field in conversation));
});

test("device lifecycle stays on the selected same-origin backend",async t=>{
  const {createBackendAdapter}=await loadBackend();
  const calls=[];
  mockBrowser(t,async(path,init)=>{
    calls.push([path,init.method??"GET",init.credentials,init.cache]);
    return Response.json({});
  });
  for(const kind of ["edge","nestjs"]){
    const adapter=createBackendAdapter(kind,{organizationSlug:"team"});
    for(const method of ["GET","POST","DELETE"]) {
      await adapter.pushRequest({method});
      assert.deepEqual(calls.pop(),[kind==="edge"?"/api/notifications/subscriptions":"/api/nest/notifications/subscriptions",
        method,"same-origin","no-store"]);
    }
  }
});

for(const locks of [true,false])test("ticket and history share one 401 rotation, locks="+locks,async t=>{
 let refresh=0,probe=0,stops=0;
 const calls=new Map();
 mockBrowser(t,async(url,init)=>{
   assert.equal(init.headers.authorization,undefined);
   if(url.endsWith("/auth/login"))return Response.json({user});
   if(url.endsWith("/auth/logout"))return new Response(null,{status:204});
   if(url.endsWith("/auth/refresh")){refresh++;return Response.json({user})}
   if(url.endsWith("/auth/me")){probe++;return new Response(null,{status:401})}
   const ticket=url.endsWith("/realtime/ticket");
   assert.ok(ticket||url.includes("/messages?"));
   if(ticket)assert.equal(init.method,"POST");
   const n=(calls.get(url)??0)+1;calls.set(url,n);
   if(n===1)return new Response(null,{status:401});
   return Response.json(ticket?{ticket:"opaque"}:{items:[],nextCursor:null});
 },locks?{request:(_key,fn)=>fn()}:undefined);
 const adapter=(await loadBackend()).createBackendAdapter("nestjs",{organizationSlug:"preview"});
 await adapter.login({email:user.email,password:"fixture",clientNonce:"test"});
 adapter.onRealtimeStop(()=>stops++);
 const result=await Promise.all([adapter.realtimeTicket(new AbortController().signal),adapter.getMessages("chat",null,30)]);
 assert.ok(result.every(r=>r.ok));assert.deepEqual([...calls.values()],[2,2]);
 assert.deepEqual([refresh,probe],[1,Number(locks)]);
 await adapter.logout();assert.equal(stops,1);
});

test("preview AV adapter fails closed on unknown, mismatched and infected replies",async t=>{
  const {createBackendAdapter}=await loadBackend();
  const id=crypto.randomUUID();
  const path="/conversations/"+crypto.randomUUID()+"/media";
  let reply, calls=0;
  mockBrowser(t,async url=>{
    if(url.endsWith("/auth/login"))return Response.json({user});
    if(url.endsWith(path)) return Response.json({upload:{id,scanStatus:"PENDING"}},{status:202});
    assert.equal(url,"/api/nest/media/"+id+"/scan-status");
    calls++;
    return Response.json(reply);
  });
  const api=createBackendAdapter("nestjs",{organizationSlug:"sample"});
  await api.login({email:user.email,password:"example"});
  const states=[];
  const stop=api.watchScans(state=>states.push(state));
  for (const scanStatus of ["INFECTED","SCAN_FAILED","UNKNOWN","CLEAN"]) {
    reply={scanStatus,terminal:true,mediaId:scanStatus==="CLEAN"?crypto.randomUUID():id};
    const result=await api.mediaRequest(path,{method:"POST",body:new FormData()});
    assert.equal(result.status,422);
    assert.equal((await result.json()).upload,undefined);
    assert.equal(states.at(-1),scanStatus==="INFECTED"?"INFECTED":"SCAN_FAILED");
  }
  assert.equal(calls,4);
  stop();
});

test("preview AV dispose cancels pending status and never returns usable media",async t=>{
  const {createBackendAdapter}=await loadBackend();
  const id=crypto.randomUUID();
  const started=Promise.withResolvers();
  mockBrowser(t,async (url,init)=>{
    if(url.endsWith("/auth/login"))return Response.json({user});
    if(url.endsWith("/media"))return Response.json({upload:{id,scanStatus:"PENDING"}},{status:202});
    assert.ok(url.endsWith("/scan-status"));
    started.resolve();
    return new Promise((_,reject)=>init.signal.addEventListener("abort",()=>reject(Error("cancelled"))));
  });
  const api=createBackendAdapter("nestjs",{organizationSlug:"sample"});
  await api.login({email:user.email,password:"example"});
  const stop=api.watchScans(()=>{});
  const result=api.mediaRequest("/conversations/"+id+"/media",{method:"POST",body:new FormData()});
  await started.promise;
  stop();
  assert.equal((await result).status,422);
});
