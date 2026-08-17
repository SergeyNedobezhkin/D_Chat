import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("desktop render failures show a safe recovery surface", async () => {
  const [page, boundary, theme] = await Promise.all([
    source("app/page.tsx"),
    source("app/AppErrorBoundary.tsx"),
    source("app/messenger-refresh.css"),
  ]);

  assert.match(page, /<AppErrorBoundary>[\s\S]*?<DChatExperience/u);
  assert.match(boundary, /getDerivedStateFromError/u);
  assert.match(boundary, /Восстановить веб-версию/u);
  assert.match(boundary, /Аккаунт, сообщения, файлы и подписка[^\n]+не удаляются/u);
  assert.match(boundary, /name\.startsWith\("dchat-pwa-"\)/u);
  assert.match(boundary, /registration\.update\(\)/u);
  assert.doesNotMatch(boundary, /registration\.unregister\(\)/u);
  assert.match(boundary, /DCHAT_UI_STORAGE_KEYS/u);
  assert.match(boundary, /searchParams\.delete\("recovery"\)/u);
  assert.doesNotMatch(
    boundary,
    /document\.cookie|indexedDB\.|sessionStorage\.(?:clear|removeItem)/u,
  );
  assert.match(theme, /\.app-recovery\s*\{/u);
});

test("the service worker heals stale static assets online and keeps offline fallback", async () => {
  const worker = await source("public/sw.js");
  const networkFirstStart = worker.indexOf("async function networkFirstStatic");
  const handlerStart = worker.indexOf('self.addEventListener("fetch"');

  assert.ok(networkFirstStart > 0);
  assert.ok(handlerStart > networkFirstStart);
  const networkFirst = worker.slice(networkFirstStart, handlerStart);
  assert.ok(networkFirst.indexOf("await fetch(request") >= 0);
  assert.ok(
    networkFirst.indexOf("await fetch(request") <
      networkFirst.indexOf("await cache.match(request)"),
    "network must be tried before a cached JavaScript or CSS asset",
  );
  assert.match(networkFirst, /fetch\(request, \{ cache: "no-cache" \}\)/u);
  assert.match(networkFirst, /if \(cached\)[\s\S]*?return cached/u);
  assert.match(networkFirst, /if \(!response\.ok\)[\s\S]*?cache\.match\(request\)/u);
  assert.doesNotMatch(worker, /cacheFirstStatic/u);
  assert.match(worker, /url\.pathname\.startsWith\("\/assets\/"\)/u);
});

test("outgoing text, files and video notes use a calm light surface", async () => {
  const theme = await source("app/messenger-refresh.css");
  const calmStart = theme.indexOf("/* Calm outgoing messages:");

  assert.ok(calmStart > 0);
  const calmTheme = theme.slice(calmStart);
  assert.match(
    calmTheme,
    /\.message-row\.own \.message-bubble:not\(\.is-sticker\)[\s\S]*?background:\s*linear-gradient\(145deg, #f5f4f8, #eceff4\);/u,
  );
  assert.match(
    calmTheme,
    /\.message-bubble\.is-video-message:not\(\.is-sticker\)[\s\S]*?background:\s*transparent;/u,
  );
  assert.match(
    calmTheme,
    /\.message-bubble\.is-video-message[\s\S]*?\.message-meta[\s\S]*?border-radius:\s*999px;/u,
  );
  assert.match(calmTheme, /\.message-row\.own \.attachment-card\s*\{/u);
  assert.doesNotMatch(calmTheme, /#7868e2|#5645c3|purple outgoing/iu);
});
