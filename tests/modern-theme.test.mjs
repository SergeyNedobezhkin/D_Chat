import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("the modern messenger layer loads after legacy global styles", async () => {
  const [layout, theme] = await Promise.all([
    source("app/layout.tsx"),
    source("app/messenger-refresh.css"),
  ]);

  const globalsIndex = layout.indexOf('import "./globals.css"');
  const refreshIndex = layout.indexOf('import "./messenger-refresh.css"');
  assert.ok(globalsIndex >= 0);
  assert.ok(refreshIndex > globalsIndex);
  assert.match(theme, /\.messenger-shell,\s*\.messenger-shell\[class\*="accent-"\]/u);
  assert.match(theme, /@media \(max-width: 1023px\)/u);
  assert.match(theme, /@media \(max-width: 767px\)/u);
  assert.match(theme, /@media \(max-width: 340px\)/u);
  assert.match(theme, /color-scheme/u);
  assert.match(theme, /\.messenger-shell ~ \.mobile-nav/u);
  assert.doesNotMatch(theme, /\.messenger-shell \.mobile-nav/u);
  assert.doesNotMatch(theme, /#050a12|#091321|#0d1929/u);
});

test("public product copy is messenger-first rather than corporate", async () => {
  const [layout, manifest, invite, experience] = await Promise.all([
    source("app/layout.tsx"),
    source("app/manifest.ts"),
    source("app/invite/InviteOnboarding.tsx"),
    source("app/DChatExperience.tsx"),
  ]);

  assert.match(layout, /DChat — мессенджер/u);
  assert.match(manifest, /Современный мессенджер/u);
  assert.match(invite, /<small>мессенджер<\/small>/u);
  assert.match(experience, /Ваше пространство для общения/u);
  assert.match(experience, /Электронная почта/u);
  assert.doesNotMatch(layout, /Деловой мессенджер/u);
  assert.doesNotMatch(manifest, /Деловой мессенджер/u);
  assert.doesNotMatch(invite, /business messenger/u);
  assert.doesNotMatch(experience, /Рабочая почта|рабочая сессия/u);
});

test("mobile call history preserves navigation and header actions use stable classes", async () => {
  const [shell, theme] = await Promise.all([
    source("app/DChatShell.tsx"),
    source("app/messenger-refresh.css"),
  ]);

  assert.match(shell, /callHistoryOpen \? "call-history-open" : ""/u);
  assert.match(shell, /className="desktop-call-action"/u);
  assert.match(shell, /className="conversation-pin-action"/u);
  assert.match(shell, /className="conversation-search-action"/u);
  assert.match(shell, /className="conversation-info-action"/u);
  assert.match(
    theme,
    /\.messenger-shell\.call-history-open ~ \.mobile-nav\s*\{\s*display: grid;/u,
  );
  assert.doesNotMatch(theme, /header-actions[^{}]*nth-child/u);
});
