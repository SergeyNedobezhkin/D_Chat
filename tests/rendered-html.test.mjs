import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

test("builds the DChat workspace instead of the starter", async () => {
  const [
    page,
    experience,
    shell,
    layout,
    globalStyles,
    welcomeStyles,
    builtAssets,
  ] = await Promise.all([
    readFile(new URL("app/page.tsx", root), "utf8"),
    readFile(new URL("app/DChatExperience.tsx", root), "utf8"),
    readFile(new URL("app/DChatShell.tsx", root), "utf8"),
    readFile(new URL("app/layout.tsx", root), "utf8"),
    readFile(new URL("app/globals.css", root), "utf8"),
    readFile(new URL("app/welcome.css", root), "utf8"),
    readdir(new URL("dist/client/assets", root)),
  ]);

  assert.match(layout, /<html lang="ru"/);
  assert.match(layout, /manifest:\s*"\/manifest\.webmanifest"/);
  assert.match(layout, /socialImageUrl/);
  assert.match(page, /DChatExperience/);
  assert.match(experience, /DChatShell/);
  assert.match(experience, /\/api\/auth\/register/);
  assert.match(experience, /\/api\/auth\/login/);
  assert.match(experience, /\/api\/auth\/logout/);
  assert.match(experience, /\/api\/auth\/oauth\/github\/start/);
  assert.match(experience, /\/api\/auth\/oauth\/google\/start/);
  assert.match(experience, /welcome-dchat-v2\.webp/);
  assert.match(experience, /Ожидаем одобрения/);
  assert.match(experience, /После одобрения войдите тем же способом/);
  assert.match(experience, /Безопасный вход и защищённая рабочая сессия/);
  assert.doesNotMatch(experience, /Новые аккаунты активирует администратор/);
  assert.match(experience, /welcome-character-motion/);
  assert.match(experience, /welcome-art-preview/);
  assert.match(experience, /welcome-feedback-slot/);
  assert.match(welcomeStyles, /\/icons\/dchat-mark\.svg/);
  assert.match(
    welcomeStyles,
    /\.welcome-feedback-slot\s*\{[^}]*min-height:\s*46px/s,
  );
  assert.match(welcomeStyles, /animation-delay:\s*160ms/);
  assert.match(globalStyles, /min-width:\s*280px/);
  assert.match(
    globalStyles,
    /\.header-actions\s*>\s*\.icon-button:nth-child\(4\)/,
  );
  assert.match(globalStyles, /@media \(max-width:\s*359px\)/);
  assert.match(globalStyles, /@media \(pointer:\s*coarse\)/);
  assert.match(globalStyles, /@media \(prefers-reduced-motion:\s*reduce\)/);
  assert.match(globalStyles, /env\(safe-area-inset-left\)/);
  assert.match(shell, /DChat/);
  assert.doesNotMatch(shell, /Проект Север/);
  assert.doesNotMatch(shell, /Команда продукта/);
  assert.match(shell, /Выберите чат/);
  assert.match(shell, /Сохранённые контакты/);
  assert.match(shell, /Группы/);
  assert.match(shell, /function VideoNote/);
  assert.match(shell, /recorderVideoRef\.current/);
  assert.match(shell, /video\.srcObject = stream/);
  assert.match(shell, /recorder\.requestData\(\)/);
  assert.match(shell, /videoBitsPerSecond:\s*1_400_000/);
  assert.match(shell, /compact/);
  assert.match(shell, /uploadResponse\.json\(\)\.catch/);
  assert.match(shell, /Сжатое/);
  assert.doesNotMatch(shell, /Клиентская встреча/);
  assert.match(shell, /Контекст разговора/);
  assert.doesNotMatch(shell, /Все изменения синхронизированы/);
  assert.doesNotMatch(
    `${page}\n${experience}\n${shell}\n${layout}`,
    /codex-preview|Your site is taking shape/,
  );
  assert.ok(
    builtAssets.some((filename) => /^DChatExperience-[\w-]+\.js$/.test(filename)),
    "production client bundle must contain onboarding, auth, and DChatShell",
  );
});

test("removes starter assets and keeps production PWA wiring", async () => {
  const [page, layout, manifest, serviceWorker, packageJson, chatgptAuth] =
    await Promise.all([
      readFile(new URL("app/page.tsx", root), "utf8"),
      readFile(new URL("app/layout.tsx", root), "utf8"),
      readFile(new URL("app/manifest.ts", root), "utf8"),
      readFile(new URL("public/sw.js", root), "utf8"),
      readFile(new URL("package.json", root), "utf8"),
      readFile(new URL("app/chatgpt-auth.ts", root), "utf8"),
    ]);

  const previewFiles = await readdir(new URL("app/_sites-preview", root), {
    recursive: true,
  }).catch((error) => {
    if (error?.code === "ENOENT") return [];
    throw error;
  });
  assert.deepEqual(previewFiles, []);
  await access(new URL("public/og.png", root));
  await access(new URL("public/og-release-v2.png", root));
  await access(new URL("public/stickers/deal.png", root));
  await access(new URL("public/icons/icon-192.png", root));
  await access(new URL("public/icons/icon-512.png", root));

  assert.match(page, /getChatGPTUser/);
  assert.match(page, /dynamic\s*=\s*"force-dynamic"/);
  assert.match(
    chatgptAuth,
    /DCHAT_TRUST_SITES_IDENTITY\s*!==\s*"enabled"/,
  );
  assert.match(layout, /<PwaRegister \/>/);
  assert.match(layout, /welcome\.css/);
  assert.match(layout, /socialImageUrl/);
  assert.match(manifest, /display:\s*"standalone"/);
  assert.match(manifest, /purpose:\s*"maskable"/);
  assert.match(serviceWorker, /HTML can contain private conversation state/);
  assert.match(packageJson, /"name": "d-chat"/);
  assert.match(packageJson, /cross-env WRANGLER_LOG_PATH/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);
});

test("business sticker pack is complete, square and alpha-enabled", async () => {
  const stickerIds = [
    "deal",
    "focus",
    "launch",
    "thinking",
    "coffee",
    "support",
    "done",
    "approved",
    "review",
    "blocked",
    "trophy",
    "weekend",
  ];
  const shell = await readFile(new URL("app/DChatShell.tsx", root), "utf8");

  for (const stickerId of stickerIds) {
    const image = await readFile(
      new URL(`public/stickers/${stickerId}.png`, root),
    );
    assert.deepEqual(
      [...image.subarray(0, 8)],
      [137, 80, 78, 71, 13, 10, 26, 10],
    );
    assert.equal(image.readUInt32BE(16), 512);
    assert.equal(image.readUInt32BE(20), 512);
    assert.ok(
      image[25] === 4 || image[25] === 6,
      `${stickerId}.png must retain an alpha channel`,
    );
    assert.match(shell, new RegExp(`/stickers/${stickerId}\\.png`));
  }
});
