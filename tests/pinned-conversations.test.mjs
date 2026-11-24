import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("personal pinned conversations have an ordered durable schema distinct from pinned topics", async () => {
  const [schema, schemaInit, migration] = await Promise.all([
    source("db/schema.ts"),
    source("lib/server/schema-init.ts"),
    source("drizzle/0013_woozy_king_bedlam.sql"),
  ]);

  for (const value of [schema, schemaInit, migration]) {
    assert.match(value, /user_conversation_pins/);
    assert.match(value, /user_conversation_pins_user_position_uidx/);
    assert.match(value, /user_conversation_pins_conversation_idx/);
    assert.match(value, /position/);
  }
  assert.match(schema, /between 0 and 7/);
  assert.match(schemaInit, /position BETWEEN 0 AND 7/);
  assert.match(migration, /REFERENCES `users`\(`id`\)/);
  assert.match(migration, /REFERENCES `conversations`\(`id`\)/);
  assert.match(schema, /separate from `conversation_pins`/);

  const database = new DatabaseSync(":memory:");
  try {
    database.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY NOT NULL);
      CREATE TABLE conversations (id TEXT PRIMARY KEY NOT NULL);
      INSERT INTO users (id) VALUES ('viewer');
      INSERT INTO conversations (id) VALUES ('chat-1'), ('chat-2'), ('chat-3');
    `);
    database.exec(migration.replaceAll("--> statement-breakpoint", ""));
    const columns = database
      .prepare("PRAGMA table_info(user_conversation_pins)")
      .all()
      .map((column) => column.name);
    assert.deepEqual(columns, [
      "tenant_id",
      "user_id",
      "conversation_id",
      "position",
      "created_at",
      "updated_at",
    ]);
    database.exec(`
      INSERT INTO user_conversation_pins
        (tenant_id, user_id, conversation_id, position)
      VALUES ('tenant', 'viewer', 'chat-1', 0)
    `);
    assert.throws(() =>
      database.exec(`
        INSERT INTO user_conversation_pins
          (tenant_id, user_id, conversation_id, position)
        VALUES ('tenant', 'viewer', 'chat-2', 0)
      `),
    );
    assert.throws(() =>
      database.exec(`
        INSERT INTO user_conversation_pins
          (tenant_id, user_id, conversation_id, position)
        VALUES ('tenant', 'viewer', 'chat-3', 8)
      `),
    );
  } finally {
    database.close();
  }
});

test("pin replacement is bounded, membership scoped and atomic for D1 and libSQL", async () => {
  const service = await source("lib/server/pinned-conversations.ts");

  assert.match(service, /MAX_PINNED_CONVERSATIONS = 8/);
  assert.match(service, /validateResourceId\(conversationId, "conversationId"\)/);
  assert.match(service, /new Set\(result\)\.size !== result\.length/);
  assert.match(service, /INNER JOIN members AS membership/);
  assert.match(service, /membership\.tenant_id = \?/);
  assert.match(service, /membership\.user_id = \?/);
  assert.match(service, /conversation\.status = 'active'/);
  assert.match(service, /DELETE FROM user_conversation_pins/);
  assert.match(service, /INSERT INTO user_conversation_pins/);
  assert.match(service, /await d1\.batch\(statements\)/);
  assert.match(service, /user\.pinned_conversations\.update/);
  assert.doesNotMatch(service, /localStorage|sessionStorage/);
});

test("pinned conversation API and bootstrap require a viewer and same-origin writes", async () => {
  const [route, bootstrap, chat] = await Promise.all([
    source("app/api/pinned-conversations/route.ts"),
    source("app/api/bootstrap/route.ts"),
    source("lib/server/chat.ts"),
  ]);

  assert.match(route, /export async function GET/);
  assert.match(route, /export async function PUT/);
  assert.equal(route.match(/await requireViewer\(request\)/g)?.length, 2);
  assert.match(route, /requireSameOriginMutation\(request\)/);
  assert.match(route, /readJsonObject\(request\)/);
  assert.match(route, /replacePinnedConversationIds/);
  assert.match(bootstrap, /listPinnedConversationIds\(viewer\)/);
  assert.match(bootstrap, /loadWorkspace\(viewer, pinnedConversationIds\)/);
  assert.match(bootstrap, /pinnedConversationIds/);
  assert.match(chat, /missingPinnedConversationIds/);
  assert.match(chat, /inArray\(conversations\.id, missingPinnedConversationIds\)/);
});

test("the sidebar rail contains only durable pins and keeps contacts and admin in navigation", async () => {
  const [shell, bar, styles] = await Promise.all([
    source("app/DChatShell.tsx"),
    source("app/PinnedChatsBar.tsx"),
    source("app/PinnedChatsBar.module.css"),
  ]);
  const sidebarStart = shell.indexOf('<aside className="sidebar"');
  const searchStart = shell.indexOf('<div className="sidebar-search"', sidebarStart);
  const sidebarTop = shell.slice(sidebarStart, searchStart);

  assert.ok(sidebarStart > 0 && searchStart > sidebarStart);
  assert.match(sidebarTop, /<PinnedChatsBar/);
  assert.doesNotMatch(sidebarTop, /<strong>Контакты<\/strong>/);
  assert.doesNotMatch(sidebarTop, /<strong>Управление<\/strong>/);
  assert.match(sidebarTop, /<span>Звонки<\/span>/);
  assert.match(sidebarTop, /className="section-nav"/);
  assert.match(shell, /href="\/admin"/);
  assert.match(shell, /openDirectory/);
  assert.doesNotMatch(shell, /const quickConversations/);
  assert.match(shell, /fetch\("\/api\/pinned-conversations"/);
  assert.match(shell, /toggleSelectedConversationPin/);

  assert.match(bar, /Закреплённые/);
  assert.match(bar, /onUpdatePinnedConversationIds/);
  assert.match(bar, /movePin/);
  assert.match(bar, /ArrowUp/);
  assert.match(bar, /ArrowDown/);
  assert.match(bar, /aria-modal="true"/);
  assert.match(bar, /До восьми диалогов/);
  assert.doesNotMatch(bar, /истори|stories/iu);
  assert.match(bar, /createPortal\(/);
  assert.match(bar, /document\.body/);
  assert.match(bar, /ref=\{triggerRef\}/);
  assert.match(bar, /ref=\{pickerRef\}/);
  assert.match(bar, /event\.key !== "Tab"/);
  assert.match(bar, /picker\.querySelectorAll<HTMLElement>\(focusableSelector\)/);
  assert.match(bar, /last\.focus\(\)/);
  assert.match(bar, /first\.focus\(\)/);
  assert.match(bar, /requestAnimationFrame\(\(\) => opener\?\.focus\(\)\)/);
  assert.match(
    styles,
    /\.avatar\s*\{[\s\S]*?background:\s*var\(--ui-accent-soft\);[\s\S]*?color:\s*var\(--ui-accent-hover\)/,
  );
  assert.match(
    styles,
    /\.miniAvatar\s*\{[\s\S]*?background:\s*var\(--ui-accent-soft\);[\s\S]*?color:\s*var\(--ui-accent-hover\)/,
  );
  assert.match(
    styles,
    /\.picker\s*\{[\s\S]*?overflow-y:\s*auto;[\s\S]*?overscroll-behavior-y:\s*contain;/,
  );
  assert.match(
    styles,
    /\.picker\s*>\s*header\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?top:\s*0;/,
  );
  assert.match(styles, /\.close\s*\{[\s\S]*?width:\s*42px;[\s\S]*?height:\s*42px;/);
  assert.match(
    styles,
    /\.orderControls button\s*\{[\s\S]*?width:\s*40px;[\s\S]*?height:\s*40px;/,
  );
  assert.match(
    styles,
    /\.search button\s*\{[\s\S]*?width:\s*40px;[\s\S]*?height:\s*40px;/,
  );
  assert.match(
    styles,
    /@media \(max-width:\s*390px\)[\s\S]*?\.row\s*\{[\s\S]*?grid-template-columns:\s*40px minmax\(0, 1fr\);[\s\S]*?\.row \.orderControls\s*\{[\s\S]*?grid-column:\s*1 \/ -1;/,
  );
});
