import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const root = new URL("../", import.meta.url);

async function loadServiceWorker(overrides = {}) {
  const source = await readFile(new URL("public/sw.js", root), "utf8");
  const listeners = new Map();
  const notifications = [];
  const cacheOpenCalls = [];
  const cachePutCalls = [];
  const offlineResponse = new Response("offline", {
    headers: { "content-type": "text/html" },
  });

  const cache = {
    async delete() {
      return true;
    },
    async keys() {
      return [];
    },
    async match(request) {
      return overrides.staticCacheMatch?.(request);
    },
    async put(request) {
      cachePutCalls.push(request);
    },
  };

  const cachesMock = {
    async delete() {
      return true;
    },
    async keys() {
      return [];
    },
    async match(path) {
      return path === "/offline.html" ? offlineResponse.clone() : undefined;
    },
    async open(name) {
      cacheOpenCalls.push(name);
      return cache;
    },
  };

  const self = {
    addEventListener(type, handler) {
      listeners.set(type, handler);
    },
    clients: {
      async claim() {},
      async matchAll() {
        return overrides.windowClients ?? [];
      },
      async openWindow() {},
    },
    location: { origin: "https://dchat.test" },
    registration: {
      async showNotification(title, options) {
        notifications.push({ options, title });
      },
    },
    async skipWaiting() {},
  };

  const context = {
    URL,
    Request,
    Response,
    caches: cachesMock,
    console,
    fetch: async () => new Response("network"),
    self,
    ...overrides,
  };

  vm.runInNewContext(source, context, { filename: "public/sw.js" });

  return {
    cacheOpenCalls,
    cachePutCalls,
    listeners,
    notifications,
  };
}

test("manifest is installable and supplies any plus maskable PNG icons", async () => {
  const manifest = await readFile(new URL("app/manifest.ts", root), "utf8");

  assert.match(manifest, /start_url:\s*"\/"/);
  assert.match(manifest, /scope:\s*"\/"/);
  assert.match(manifest, /display:\s*"standalone"/);
  assert.match(manifest, /icon-192\.png/);
  assert.match(manifest, /icon-512\.png/);
  assert.match(manifest, /icon-maskable-512\.png/);
  assert.match(manifest, /dchat-mark\.svg/);
  assert.match(manifest, /purpose:\s*"maskable"/);
});

test("mobile welcome uses the responsive light auth scene and the service worker refreshes the DChat mark", async () => {
  const [experience, authStyles, worker] = await Promise.all([
    readFile(new URL("app/DChatExperience.tsx", root), "utf8"),
    readFile(new URL("app/auth-premium.css", root), "utf8"),
    readFile(new URL("public/sw.js", root), "utf8"),
  ]);

  assert.match(experience, /welcome-screen auth-premium/);
  assert.match(experience, /Всё важное — рядом/);
  assert.match(authStyles, /@media \(max-width:\s*560px\)/);
  assert.match(authStyles, /color-scheme:\s*light/);
  assert.match(worker, /dchat-pwa-v5/);
  assert.match(worker, /\/icons\/dchat-mark\.svg/);
});

test("generated icons are valid PNG files with their declared dimensions", async () => {
  const expectedSizes = new Map([
    ["public/icons/apple-touch-icon.png", [180, 180]],
    ["public/icons/icon-192.png", [192, 192]],
    ["public/icons/icon-512.png", [512, 512]],
    ["public/icons/icon-maskable-512.png", [512, 512]],
  ]);

  for (const [path, [expectedWidth, expectedHeight]] of expectedSizes) {
    const png = await readFile(new URL(path, root));
    assert.deepEqual([...png.subarray(0, 8)], [
      137, 80, 78, 71, 13, 10, 26, 10,
    ]);
    assert.equal(png.readUInt32BE(16), expectedWidth);
    assert.equal(png.readUInt32BE(20), expectedHeight);
  }
});

test("service worker never intercepts authenticated or API requests", async () => {
  let networkCalls = 0;
  const sw = await loadServiceWorker({
    fetch: async () => {
      networkCalls += 1;
      return new Response("private");
    },
  });

  const blockedRequests = [
    {
      cache: "default",
      destination: "",
      headers: new Headers(),
      method: "GET",
      mode: "cors",
      url: "https://dchat.test/api/messages",
    },
    {
      cache: "default",
      destination: "script",
      headers: new Headers({ authorization: "Bearer secret" }),
      method: "GET",
      mode: "cors",
      url: "https://dchat.test/_next/static/chunks/app.js",
    },
  ];

  for (const request of blockedRequests) {
    let responsePromise;
    sw.listeners.get("fetch")({
      request,
      respondWith(value) {
        responsePromise = value;
      },
    });
    assert.equal(responsePromise, undefined);
  }

  assert.equal(networkCalls, 0);
  assert.deepEqual(sw.cacheOpenCalls, []);
});

test("failed navigation receives the static offline fallback without caching HTML", async () => {
  const sw = await loadServiceWorker({
    fetch: async () => {
      throw new TypeError("offline");
    },
  });
  let responsePromise;

  sw.listeners.get("fetch")({
    request: {
      cache: "default",
      destination: "document",
      headers: new Headers(),
      method: "GET",
      mode: "navigate",
      url: "https://dchat.test/",
    },
    respondWith(value) {
      responsePromise = value;
    },
  });

  const response = await responsePromise;
  assert.equal(await response.text(), "offline");
  assert.deepEqual(sw.cacheOpenCalls, []);
});

test("runtime cache rejects framework responses marked private", async () => {
  const privateResponse = {
    headers: new Headers({
      "cache-control": 'private="Authorization", max-age=300',
    }),
    ok: true,
    type: "basic",
  };
  const sw = await loadServiceWorker({
    fetch: async () => privateResponse,
  });
  let responsePromise;

  sw.listeners.get("fetch")({
    request: {
      cache: "default",
      destination: "script",
      headers: new Headers(),
      method: "GET",
      mode: "cors",
      url: "https://dchat.test/_next/static/chunks/app.js",
    },
    respondWith(value) {
      responsePromise = value;
    },
  });

  assert.equal(await responsePromise, privateResponse);
  assert.equal(sw.cacheOpenCalls.length, 1);
  assert.deepEqual(sw.cachePutCalls, []);
});

test("online static requests bypass an older cached chunk", async () => {
  let cacheReads = 0;
  const sw = await loadServiceWorker({
    fetch: async () => new Response("current chunk"),
    staticCacheMatch: async () => {
      cacheReads += 1;
      return new Response("stale chunk");
    },
  });
  let responsePromise;

  sw.listeners.get("fetch")({
    request: {
      cache: "default",
      destination: "script",
      headers: new Headers(),
      method: "GET",
      mode: "cors",
      url: "https://dchat.test/assets/current.js",
    },
    respondWith(value) {
      responsePromise = value;
    },
  });

  assert.equal(await (await responsePromise).text(), "current chunk");
  assert.equal(cacheReads, 0);
});

test("offline static requests retain the last cached chunk as a fallback", async () => {
  let cacheReads = 0;
  const sw = await loadServiceWorker({
    fetch: async () => {
      throw new TypeError("offline");
    },
    staticCacheMatch: async () => {
      cacheReads += 1;
      return new Response("cached chunk");
    },
  });
  let responsePromise;

  sw.listeners.get("fetch")({
    request: {
      cache: "default",
      destination: "style",
      headers: new Headers(),
      method: "GET",
      mode: "cors",
      url: "https://dchat.test/assets/current.css",
    },
    respondWith(value) {
      responsePromise = value;
    },
  });

  assert.equal(await (await responsePromise).text(), "cached chunk");
  assert.equal(cacheReads, 1);
});

test("temporarily unavailable static assets use the cached fingerprint", async () => {
  let cacheReads = 0;
  const sw = await loadServiceWorker({
    fetch: async () => new Response("deploying", { status: 503 }),
    staticCacheMatch: async () => {
      cacheReads += 1;
      return new Response("last working chunk");
    },
  });
  let responsePromise;

  sw.listeners.get("fetch")({
    request: {
      cache: "default",
      destination: "script",
      headers: new Headers(),
      method: "GET",
      mode: "cors",
      url: "https://dchat.test/assets/current.js",
    },
    respondWith(value) {
      responsePromise = value;
    },
  });

  assert.equal(await (await responsePromise).text(), "last working chunk");
  assert.equal(cacheReads, 1);
});

test("push notifications hide message previews and reject external URLs by default", async () => {
  const sw = await loadServiceWorker();
  let pending;

  sw.listeners.get("push")({
    data: {
      json() {
        return {
          body: "Секретный текст",
          title: "Имя отправителя",
          url: "https://evil.test/phishing",
        };
      },
    },
    waitUntil(value) {
      pending = value;
    },
  });

  await pending;
  assert.equal(sw.notifications.length, 1);
  assert.equal(sw.notifications[0].title, "D_Chat");
  assert.doesNotMatch(sw.notifications[0].options.body, /Секретный/);
  assert.equal(sw.notifications[0].options.data.url, "/");
});

test("privacy-safe incoming call push remains identifiable without a preview", async () => {
  const sw = await loadServiceWorker();
  let pending;

  sw.listeners.get("push")({
    data: {
      json() {
        return {
          type: "call",
          preview: false,
          title: "Скрытое имя",
          body: "Скрытый звонок",
          url: "/?source=notification&conversation=conv_test",
        };
      },
    },
    waitUntil(value) {
      pending = value;
    },
  });

  await pending;
  assert.equal(sw.notifications[0].title, "D_Chat");
  assert.match(sw.notifications[0].options.body, /Входящий звонок/u);
  assert.doesNotMatch(sw.notifications[0].options.body, /Скрыт/u);
  assert.equal(
    sw.notifications[0].options.data.url,
    "/?source=notification&conversation=conv_test",
  );
});

test("a focused same-origin client suppresses the OS notification and receives metadata only", async () => {
  const foregroundMessages = [];
  const sw = await loadServiceWorker({
    windowClients: [
      {
        focused: true,
        url: "https://dchat.test/",
        visibilityState: "visible",
        postMessage(message) {
          foregroundMessages.push(message);
        },
      },
      {
        focused: true,
        url: "https://other.test/",
        visibilityState: "visible",
        postMessage() {
          throw new Error("Cross-origin clients must not receive push metadata.");
        },
      },
    ],
  });
  let pending;

  sw.listeners.get("push")({
    data: {
      json() {
        return {
          type: "message",
          preview: true,
          title: "Секретное имя",
          body: "Секретный текст",
          tag: "dchat-conversation-conv_test",
          timestamp: 1_800_000_000_000,
          url: "/?source=notification&conversation=conv_test",
        };
      },
    },
    waitUntil(value) {
      pending = value;
    },
  });

  await pending;
  assert.deepEqual(sw.notifications, []);
  assert.equal(foregroundMessages.length, 1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(foregroundMessages[0])),
    {
      type: "PUSH_RECEIVED",
      notification: {
        type: "message",
        url: "/?source=notification&conversation=conv_test",
        tag: "dchat-conversation-conv_test",
        timestamp: 1_800_000_000_000,
      },
    },
  );
  assert.equal("title" in foregroundMessages[0].notification, false);
  assert.equal("body" in foregroundMessages[0].notification, false);
});

test("message click focuses the same origin and accepts only a conversation deep link",async()=>{
  const visited=[];
  const sw=await loadServiceWorker({windowClients:[
    {url:"https://other.invalid/",focus(){assert.fail("cross-origin");}},
    {url:"https://dchat.test/",async navigate(url){visited.push(url);return this;},async focus(){visited.push("focused");}},
  ]});
  for(const [url,expected] of [
    ["/?source=notification&conversation=conv_123","/?source=notification&conversation=conv_123"],
    ["//evil.invalid/","/"],["/admin","/"],["/?source=notification&conversation=../admin","/"],
  ]){
    let task;
    sw.listeners.get("notificationclick")({notification:{close(){},data:{url}},waitUntil(p){task=p;}});
    await task;
    assert.deepEqual(visited.splice(0),[expected,"focused"]);
  }
});
