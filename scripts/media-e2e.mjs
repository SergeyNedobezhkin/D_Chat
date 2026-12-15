import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium, request } = createRequire(join(process.env.DCHAT_BROWSER_DIR, "package.json"))("playwright-core");
const email = "bootstrap-owner@example.test";
const password = "Integration-bootstrap-owner-password";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const nest of [true, false]) {
    const origin = "http://localhost:" + (nest ? 13300 : 13310);
    const base = nest ? "http://127.0.0.1:13301/api/v1" : origin + "/api";
    const title = "Тест " + randomUUID().slice(0, 8);
    const client = await request.newContext({ extraHTTPHeaders: { origin } });
    try {
      if (process.argv.includes("--bootstrap")) {
        const owner = await client.post(base + "/auth/register", {
          data: { email, password, displayName: "Browser test", clientNonce: randomUUID() },
        });
        assert.ok(owner.ok(), "Bootstrap HTTP " + owner.status());
      }
      const login = await client.post(base + "/auth/login", { data: {
        email, password, ...(nest ? {organizationSlug:process.env.DCHAT_NEST_ORGANIZATION_SLUG} : {}),
      } });
      assert.equal(login.status(), 200);
      const headers = nest ? {authorization: "Bearer " + (await login.json()).tokens.accessToken} : {};
      const chat = await client.post(base + (nest ? "/chats" : "/conversations"), {
        headers, data: {title, clientNonce:randomUUID(), ...(nest ? {type:"GROUP"} : {kind:"group"})},
      });
      assert.equal(chat.status(), 201);
    } finally { await client.dispose(); }
    const page = await browser.newPage({ viewport: {width:1400,height:940} });
    page.setDefaultTimeout(30000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const text = "Сообщение 🚀 " + randomUUID();
    const name = "данные-" + randomUUID().slice(0, 8) + ".txt";
    const bytes = Buffer.from("Файл " + randomUUID() + "\n" + text);
    const row = page.locator(".conversation-row").filter({hasText:title});
    const message = page.locator(".message-stack").getByText(text,{exact:true});
    const attachment = page.locator(".attachment-card").filter({hasText:name});
    await page.goto(origin);
    await page.locator('input[type="email"]').fill(email);
    await page.locator('input[type="password"]').fill(password);
    const rights = nest && process.argv.includes("--bootstrap")
      ? page.waitForResponse(r => r.url().endsWith("/media/access") && r.ok())
      : null;
    await page.locator('input[type="password"]').press("Enter");
    await row.click();
    if (rights) {
      const access = await rights;
      assert.equal(access.status(), 200);
      for (const name of ["Записать голосовое сообщение", "Записать видеосообщение"]) {
        assert.ok(await page.getByRole("button", { name, exact: true }).first().isDisabled());
      }
    }
    await page.locator(".composer textarea").fill(text);
    await page.getByRole("button",{name:"Отправить сообщение",exact:true}).click();
    await message.waitFor();
    const picker = page.waitForEvent("filechooser");
    await page.getByRole("button",{name:"Прикрепить файл",exact:true}).click();
    await (await picker).setFiles({name, mimeType:"text/plain", buffer:bytes});
    await page.getByRole("button",{name:"Отправить файл",exact:true}).click();
    await attachment.waitFor();
    await page.reload();
    await row.click();
    await message.waitFor();
    await attachment.waitFor();
    if (nest) {
      assert.ok((await attachment.getAttribute("href")).startsWith("blob:"));
      const started = page.waitForEvent("download");
      await attachment.click();
      const download = await started;
      assert.deepEqual(await readFile(await download.path()), bytes);
    } else {
      const actual = await attachment.evaluate(async link => {
        const response = await fetch(link.href);
        if (!response.ok) throw new Error("Cannot read attachment");
        return Array.from(new Uint8Array(await response.arrayBuffer()));
      });
      assert.deepEqual(Buffer.from(actual),bytes);
    }
    assert.deepEqual(errors,[]);
    console.log(nest ? "NestJS" : "Edge", "login, chat, text, file, reload, byte comparison OK");
    await page.close();
  }
} finally {
  await browser.close();
}
