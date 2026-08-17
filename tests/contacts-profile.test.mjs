import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("contact directory opens a profile before starting a direct chat", async () => {
  const [shell, profile] = await Promise.all([
    source("app/DChatShell.tsx"),
    source("app/ContactProfileDialog.tsx"),
  ]);

  assert.match(shell, /const openContactProfile = \(user: ApiUser\) =>/u);
  assert.match(shell, /onClick=\{\(\) => openContactProfile\(user\)\}/u);
  assert.match(shell, /<ContactProfileDialog/u);
  assert.match(shell, /onMessage=\{\(\) => void openDirectConversation\(contactProfileUser\)\}/u);
  assert.match(profile, /aria-labelledby="contact-profile-title"/u);
  assert.match(profile, /user\.avatarUrl/u);
  assert.match(profile, /user\.jobTitle/u);
  assert.match(profile, /user\.bio/u);
  assert.match(profile, /user\.statusText/u);
  assert.match(profile, /user\.email/u);
  assert.match(profile, />\s*Написать\s*</u);
});

test("profile exposes explicit contact actions backed by the same-origin contacts API", async () => {
  const [shell, profile, route] = await Promise.all([
    source("app/DChatShell.tsx"),
    source("app/ContactProfileDialog.tsx"),
    source("app/api/contacts/route.ts"),
  ]);

  assert.match(profile, /Добавить в контакты/u);
  assert.match(profile, /Удалить из контактов/u);
  assert.match(shell, /method: isContact \? "DELETE" : "POST"/u);
  assert.match(shell, /credentials: "same-origin"/u);
  assert.match(route, /requireSameOriginMutation\(request\)/u);
  assert.match(route, /requireViewer\(request\)/u);
});

test("directory and contacts return profile bio without weakening tenant isolation", async () => {
  const [directory, contacts] = await Promise.all([
    source("lib/server/directory.ts"),
    source("lib/server/contacts.ts"),
  ]);

  assert.match(directory, /bio: string \| null/u);
  assert.match(directory, /\n\s+bio,/u);
  assert.match(directory, /WHERE tenant_id = \?/u);
  assert.match(directory, /AND status = 'active'/u);
  assert.match(contacts, /user\.bio,/u);
  assert.match(contacts, /contact\.tenant_id = \?/u);
  assert.match(contacts, /user\.tenant_id = contact\.tenant_id/u);
});

test("contact profile is keyboard accessible and responsive", async () => {
  const [profile, styles] = await Promise.all([
    source("app/ContactProfileDialog.tsx"),
    source("app/ContactProfileDialog.module.css"),
  ]);

  assert.match(profile, /event\.key === "Escape"/u);
  assert.match(profile, /event\.key !== "Tab"/u);
  assert.match(profile, /role="dialog"/u);
  assert.match(styles, /:focus-visible/u);
  assert.match(styles, /@media \(max-width: 540px\)/u);
  assert.match(styles, /env\(safe-area-inset-bottom\)/u);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)/u);
});

test("contacts copy is neutral and no longer relies on administrator activation", async () => {
  const shell = await source("app/DChatShell.tsx");

  assert.match(shell, /Сохранённые контакты и поиск людей/u);
  assert.match(shell, /Введите имя или email, чтобы найти любого пользователя/u);
  assert.doesNotMatch(shell, /Регистрации активирует администратор/u);
  assert.doesNotMatch(shell, /Контакт DChat/u);
});

test("desktop sidebar keeps contacts reachable while mobile uses bottom navigation", async () => {
  const [shell, styles] = await Promise.all([
    source("app/DChatShell.tsx"),
    source("app/ContactDirectoryControls.module.css"),
  ]);

  assert.match(shell, /contactDirectoryStyles\.desktopShortcut/u);
  assert.match(
    shell,
    /className=\{contactDirectoryStyles\.desktopShortcut\}[\s\S]*?onClick=\{openDirectory\}/u,
  );
  assert.match(shell, /aria-label="Открыть контакты"/u);
  assert.match(styles, /@media \(max-width: 767px\)[\s\S]*?display: none/u);
});
