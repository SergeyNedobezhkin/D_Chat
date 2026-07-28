import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

test("builds the D_Chat workspace instead of the starter", async () => {
  const [page, experience, shell, layout, builtAssets] = await Promise.all([
    readFile(new URL("app/page.tsx", root), "utf8"),
    readFile(new URL("app/DChatExperience.tsx", root), "utf8"),
    readFile(new URL("app/DChatShell.tsx", root), "utf8"),
    readFile(new URL("app/layout.tsx", root), "utf8"),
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
  assert.match(experience, /welcome-dchat-v2-mobile\.webp/);
  assert.match(shell, /D_Chat/);
  assert.match(shell, /Проект Север/);
  assert.match(shell, /Команда продукта/);
  assert.match(shell, /Внешний контур/);
  assert.match(shell, /Контекст разговора/);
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
  await access(new URL("public/welcome-dchat-v2.png", root));
  await access(new URL("public/welcome-dchat-v2.webp", root));
  await access(new URL("public/welcome-dchat-v2-mobile.webp", root));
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
