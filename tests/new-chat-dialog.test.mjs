import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("new-chat dialog uses one concise title and neutral language", async () => {
  const shell = await source("app/DChatShell.tsx");

  assert.match(shell, /id="new-chat-title"[\s\S]*?"Новый чат"/u);
  assert.doesNotMatch(shell, /Новое пространство/u);
  assert.doesNotMatch(shell, /корпоративный email/u);
  assert.doesNotMatch(shell, /user@company\.ru/u);
  assert.match(shell, /placeholder="Имя или email"/u);
  assert.match(shell, /placeholder="name@example\.com"/u);
  assert.match(shell, /Для личного диалога название можно не указывать/u);
});

test("new-chat dialog keeps search, member selection and invitation flows", async () => {
  const shell = await source("app/DChatShell.tsx");

  assert.match(shell, /<form onSubmit=\{createConversation\}>/u);
  assert.match(shell, /\/api\/users\/search\?q=/u);
  assert.match(shell, /onClick=\{\(\) => toggleNewChatUser\(user\)\}/u);
  assert.match(shell, /onClick=\{addInviteEmail\}/u);
  assert.match(shell, /fetch\("\/api\/conversations"/u);
  assert.match(shell, /fetch\("\/api\/invitations"/u);
  assert.match(
    shell,
    /participantCount === 1 && selectedNewChatUsers\.length === 1/u,
  );
  assert.match(shell, /const kind = createsDirectConversation \? "direct" : "group"/u);
  assert.match(
    shell,
    /selectedNewChatUsers\.length === 1 &&[\s\S]*?inviteEmails\.length === 0/u,
  );
  assert.match(
    shell,
    /selectedNewChatUsers\.length === 0 &&[\s\S]*?inviteEmails\.length === 1/u,
  );
});

test("a selected user plus an email invitation creates a named group, never a direct chat", async () => {
  const shell = await source("app/DChatShell.tsx");
  const createStart = shell.indexOf("const participantCount =");
  const createEnd = shell.indexOf("const inviteResults =", createStart);
  const createFlow = shell.slice(createStart, createEnd);

  assert.ok(createStart > 0);
  assert.ok(createEnd > createStart);
  assert.match(
    createFlow,
    /participantCount === 1 && selectedNewChatUsers\.length === 1/u,
  );
  assert.match(createFlow, /const kind = createsDirectConversation \? "direct" : "group"/u);
  assert.doesNotMatch(createFlow, /selectedNewChatUsers\.length === 1 \? "direct"/u);
});

test("new-chat dialog is labelled, keyboard-visible and responsive", async () => {
  const [shell, styles] = await Promise.all([
    source("app/DChatShell.tsx"),
    source("app/NewChatDialog.module.css"),
  ]);

  assert.match(shell, /NewChatDialog\.module\.css/u);
  assert.match(shell, /aria-labelledby="new-chat-title"/u);
  assert.match(shell, /aria-labelledby="new-chat-members-title"/u);
  assert.match(shell, /htmlFor="new-chat-name"/u);
  assert.match(shell, /aria-describedby="new-chat-name-hint"/u);
  assert.match(styles, /button:focus-visible/u);
  assert.match(styles, /@media \(max-width: 640px\)/u);
  assert.match(styles, /env\(safe-area-inset-bottom\)/u);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)/u);
});
