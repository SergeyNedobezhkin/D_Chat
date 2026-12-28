/* global self, caches, fetch */

"use strict";

const SW_VERSION = "dchat-pwa-v5";
const CACHE_PREFIX = "dchat-pwa-";
const SHELL_CACHE = `${CACHE_PREFIX}shell-${SW_VERSION}`;
const STATIC_CACHE = `${CACHE_PREFIX}static-${SW_VERSION}`;
const OFFLINE_URL = "/offline.html";
const MAX_STATIC_ENTRIES = 80;

const PRECACHE_URLS = [
  OFFLINE_URL,
  "/icons/dchat-mark.svg",
  "/icons/apple-touch-icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
];

const SAFE_PUBLIC_PATHS = new Set(PRECACHE_URLS);
const SAFE_STATIC_DESTINATIONS = new Set([
  "font",
  "image",
  "script",
  "style",
  "worker",
]);

const PRIVATE_ROUTE_PREFIXES = [
  "/api",
  "/auth",
  "/oauth",
  "/login",
  "/logout",
  "/sign-in",
  "/signin",
  "/session",
  "/graphql",
  "/rpc",
  "/socket",
  "/ws",
  "/messages",
  "/chats",
  "/chat",
  "/clients",
  "/crm",
  "/admin",
];

function pathMatchesPrefix(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function isPrivateRoute(pathname) {
  const normalizedPath = pathname.toLowerCase();
  return PRIVATE_ROUTE_PREFIXES.some((prefix) =>
    pathMatchesPrefix(normalizedPath, prefix),
  );
}

function carriesCredentials(request) {
  return Boolean(
    request.headers?.get("authorization") ||
      request.headers?.get("proxy-authorization") ||
      request.headers?.get("x-api-key"),
  );
}

function isSafeStaticRequest(request, url) {
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.search ||
    isPrivateRoute(url.pathname) ||
    carriesCredentials(request)
  ) {
    return false;
  }

  if (SAFE_PUBLIC_PATHS.has(url.pathname)) {
    return true;
  }

  const isBuildAsset =
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/assets/");

  return isBuildAsset && SAFE_STATIC_DESTINATIONS.has(request.destination);
}

function responseCanBeCached(response) {
  if (!response || !response.ok || response.type !== "basic") {
    return false;
  }

  const cacheControl = response.headers.get("cache-control") ?? "";
  const pragma = response.headers.get("pragma") ?? "";
  const vary = response.headers.get("vary") ?? "";

  return (
    !/(?:^|[,\s])(?:private|no-store|no-cache)(?:[=,\s]|$)/i.test(
      cacheControl,
    ) &&
    !/no-cache/i.test(pragma) &&
    vary.trim() !== "*"
  );
}

async function trimCache(cache, maxEntries) {
  const keys = await cache.keys();
  const overflow = keys.length - maxEntries;

  if (overflow > 0) {
    await Promise.all(keys.slice(0, overflow).map((key) => cache.delete(key)));
  }
}

async function networkFirstStatic(request) {
  const cache = await caches.open(STATIC_CACHE);
  try {
    const response = await fetch(request, { cache: "no-cache" });

    if (!response.ok) {
      const cached = await cache.match(request);
      if (cached) {
        return cached;
      }
    }

    if (responseCanBeCached(response)) {
      await cache.put(request, response.clone());
      await trimCache(cache, MAX_STATIC_ENTRIES);
    }

    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }
    throw error;
  }
}

async function networkNavigation(request) {
  try {
    return await fetch(request);
  } catch {
    const fallback = await caches.match(OFFLINE_URL, {
      cacheName: SHELL_CACHE,
    });

    return (
      fallback ??
      new Response("D_Chat недоступен без подключения к сети.", {
        status: 503,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        },
      })
    );
  }
}

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);

  await Promise.allSettled(
    PRECACHE_URLS.map(async (path) => {
      const request = new Request(new URL(path, self.location.origin), {
        cache: "reload",
        credentials: "omit",
      });
      const response = await fetch(request);

      if (responseCanBeCached(response)) {
        await cache.put(request, response);
      }
    }),
  );
}

async function broadcast(message) {
  const windows = await self.clients.matchAll({
    includeUncontrolled: true,
    type: "window",
  });

  for (const windowClient of windows) {
    windowClient.postMessage(message);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(precacheShell());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys();
      const currentCaches = new Set([SHELL_CACHE, STATIC_CACHE]);

      await Promise.all(
        cacheNames
          .filter(
            (name) =>
              name.startsWith(CACHE_PREFIX) && !currentCaches.has(name),
          )
          .map((name) => caches.delete(name)),
      );

      await self.clients.claim();
      await broadcast({ type: "SW_ACTIVATED", version: SW_VERSION });
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    event.waitUntil(self.skipWaiting());
    return;
  }

  if (event.data?.type === "GET_VERSION") {
    event.source?.postMessage({
      type: "SW_VERSION",
      version: SW_VERSION,
    });
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;

  if (
    request.method !== "GET" ||
    request.cache === "no-store" ||
    carriesCredentials(request)
  ) {
    return;
  }

  const url = new URL(request.url);

  if (url.origin !== self.location.origin) {
    return;
  }

  const isNavigation =
    request.mode === "navigate" || request.destination === "document";

  if (isNavigation) {
    // Page HTML can contain private conversation state and is never cached.
    event.respondWith(networkNavigation(request));
    return;
  }

  if (isSafeStaticRequest(request, url)) {
    // Online clients always receive the current fingerprinted asset. The
    // cached copy is only an offline fallback, so a poisoned/stale chunk cannot
    // trap the web app on a blank page after a deployment.
    event.respondWith(networkFirstStatic(request));
  }
});

function readPushPayload(event) {
  if (!event.data) {
    return {};
  }

  try {
    const payload = event.data.json();
    return payload && typeof payload === "object" ? payload : {};
  } catch {
    // Raw push text is intentionally ignored to prevent accidental disclosure.
    return {};
  }
}

function safeText(value, fallback, maxLength) {
  if (typeof value !== "string") {
    return fallback;
  }

  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized ? normalized.slice(0, maxLength) : fallback;
}

function safeTag(value) {
  if (typeof value !== "string") {
    return "dchat-message";
  }

  const normalized = value.replace(/[^a-zA-Z0-9:_-]/g, "").slice(0, 80);
  return normalized || "dchat-message";
}

function safeNotificationUrl(value) {
  if (typeof value !== "string" || value.length > 2048) {
    return "/";
  }

  try {
    const url = new URL(value, self.location.origin);
    const normalizedPath = url.pathname.toLowerCase();
    const blockedRoute = ["/api", "/auth", "/oauth", "/logout", "/session"].some(
      (prefix) => pathMatchesPrefix(normalizedPath, prefix),
    );

    if (url.origin !== self.location.origin || blockedRoute) {
      return "/";
    }

    const chat = url.searchParams.get("conversation");
    if (url.pathname !== "/" || url.hash || url.username || url.password ||
        url.searchParams.get("source") !== "notification" || !chat ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(chat)) return "/";
    return "/?source=notification&conversation=" + chat;
  } catch {
    return "/";
  }
}

self.addEventListener("push", (event) => {
  const payload = readPushPayload(event);
  const showPreview = payload.preview === true && safeNotificationUrl(payload.url) !== "/" &&
    ["message","call","system"].includes(payload.type);
  const isIncomingCall = payload.type === "call";
  const title = showPreview
    ? safeText(payload.title, "D_Chat", 80)
    : "D_Chat";
  const body = showPreview
    ? safeText(
        payload.body,
        isIncomingCall ? "Входящий звонок" : "Новое сообщение",
        180,
      )
    : isIncomingCall
      ? "Входящий звонок. Откройте D_Chat, чтобы ответить."
      : "Новое сообщение. Откройте D_Chat, чтобы прочитать его.";

  event.waitUntil(
    (async () => {
      const foregroundClient = await broadcastSafePushEvent(payload);
      if (foregroundClient) {
        return;
      }
      await self.registration.showNotification(title, {
      actions: [{ action: "open", title: "Открыть" }],
      badge: "/icons/icon-192.png",
      body,
      data: {
        url: safeNotificationUrl(payload.url),
      },
      icon: "/icons/icon-192.png",
      renotify: payload.renotify === true,
      silent: payload.silent === true,
      tag: safeTag(payload.tag),
      timestamp:
        typeof payload.timestamp === "number" &&
        Number.isFinite(payload.timestamp) &&
        payload.timestamp > 0
          ? payload.timestamp
          : Date.now(),
      });
    })(),
  );
});

async function broadcastSafePushEvent(payload) {
  const windows = await self.clients.matchAll({
    includeUncontrolled: true,
    type: "window",
  });
  const notificationType = ["message", "call", "system"].includes(
    payload.type,
  )
    ? payload.type
    : "system";
  const message = {
    type: "PUSH_RECEIVED",
    notification: {
      type: notificationType,
      url: safeNotificationUrl(payload.url),
      tag: safeTag(payload.tag),
      timestamp:
        typeof payload.timestamp === "number" &&
        Number.isFinite(payload.timestamp) &&
        payload.timestamp > 0
          ? payload.timestamp
          : Date.now(),
    },
  };
  let foregroundClient = false;

  for (const windowClient of windows) {
    let clientUrl;
    try {
      clientUrl = new URL(windowClient.url);
    } catch {
      continue;
    }
    if (clientUrl.origin !== self.location.origin) {
      continue;
    }
    if (
      windowClient.focused === true ||
      windowClient.visibilityState === "visible"
    ) {
      foregroundClient = true;
    }
    windowClient.postMessage(message);
  }
  return foregroundClient;
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  if (event.action && event.action !== "open") {
    return;
  }

  const targetUrl = safeNotificationUrl(event.notification.data?.url);

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        includeUncontrolled: true,
        type: "window",
      });

      for (const windowClient of windows) {
        const clientUrl = new URL(windowClient.url);

        if (clientUrl.origin !== self.location.origin) {
          continue;
        }

        const navigatedClient =
          "navigate" in windowClient
            ? await windowClient.navigate(targetUrl)
            : windowClient;

        await (navigatedClient ?? windowClient).focus();
        return;
      }

      await self.clients.openWindow(targetUrl);
    })(),
  );
});

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    broadcast({
      type: "PUSH_SUBSCRIPTION_CHANGED",
    }),
  );
});
