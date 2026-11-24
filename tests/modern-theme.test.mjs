import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("core light-theme text pairs meet WCAG AA contrast", async () => {
  const css = await source("app/design-tokens.css");
  const tokens = Object.fromEntries([...css.matchAll(/--(ui-[\w-]+):\s*(#[a-f\d]{6})/gi)].map((match) => [match[1], match[2]]));
  const luminance = (hex) => hex.slice(1).match(/../g).map((part) => parseInt(part, 16) / 255).map((n) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
  for (const [foreground, background] of [["ui-ink", "ui-surface"], ["ui-muted", "ui-surface"], ["ui-ink", "ui-canvas"], ["ui-accent", "ui-surface"], ["ui-accent-hover", "ui-accent-soft"]]) {
    assert.ok(tokens[foreground] && tokens[background], `Missing ${foreground}/${background}`);
    const values = [luminance(tokens[foreground]), luminance(tokens[background])].sort((a, b) => b - a);
    assert.ok((values[0] + 0.05) / (values[1] + 0.05) >= 4.5, `${foreground}/${background} must meet 4.5:1`);
  }
});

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
  assert.match(theme, /@media \(max-width:\s*1023px\)/u);
  assert.match(theme, /@media \(max-width:\s*767px\)/u);
  assert.match(theme, /@media \(max-width:\s*360px\)/u);
  assert.match(theme, /color-scheme/u);
  assert.match(theme, /\.messenger-shell\.call-history-open ~ \.mobile-nav/u);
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
    /\.messenger-shell\.call-history-open ~ \.mobile-nav\s*\{\s*display:\s*grid;/u,
  );
  assert.doesNotMatch(theme, /header-actions[^{}]*nth-child/u);
});
