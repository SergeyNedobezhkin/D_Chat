import { PrismaClient } from "@prisma/client";
import { control, fixture, cleaned, sameBytes, stored } from "../apps/api/test/minio-check.mjs";
import { setTimeout as wait } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium, request } = createRequire(join(process.env.DCHAT_BROWSER_DIR, "package.json"))("playwright-core");
// auth.controller.ts permits 8 logins per source per fixed minute. Docker
// may share a source across all contexts. Start a fresh quota window between
// groups, counting intervening work but never retrying a rejected assertion.
const loginWindow = 60_000;
async function nextLoginWindow(lastGroupEnd) {
  const remaining = lastGroupEnd + loginWindow - performance.now();
  if (remaining > 0) await wait(Math.ceil(remaining));
}
const email = "bootstrap-owner@example.test";
const password = "Integration-bootstrap-owner-password";
const browser = await chromium.launch({
  channel: "chrome", headless: true,
  // Keep the Windows headless runner independent of desktop GPU contention.
  args: process.platform === "win32" ? ["--disable-gpu"] : [],
});
try {
  for (const nest of [true, false]) {
    const origin = "http://localhost:" + (nest ? 13300 : 13310);
    const base = nest ? "http://127.0.0.1:13301/api/v1" : origin + "/api";
    const title = "Тест " + randomUUID().slice(0, 8);
    const client = await request.newContext({ extraHTTPHeaders: { origin } });
    let chatId;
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
      // The CLIENT suite waits for an existing row. Its fixture must outlive
      // the media chat, which is deliberately deleted to prove cascade cleanup.
      if (nest && process.argv.includes("--bootstrap")) {
        const seed = await client.post(base + "/chats", {
          headers, data: { title: "Workspace " + randomUUID(), clientNonce: randomUUID(), type: "GROUP" },
        });
        assert.equal(seed.status(), 201);
      }
      const chat = await client.post(base + (nest ? "/chats" : "/conversations"), {
        headers, data: {title, clientNonce:randomUUID(), ...(nest ? {type:"GROUP"} : {kind:"group"})},
      });
      assert.equal(chat.status(), 201);
      if(nest)chatId=(await chat.json()).chat.id;
    } finally { await client.dispose(); }
    const page = await browser.newPage({ viewport: {width:1400,height:940} });
    page.setDefaultTimeout(60000);
    const errors = [];
    if(!nest)page.on("websocket",()=>errors.push("Edge socket"));
    page.on("pageerror", e => errors.push(e.message));
    const text = "Сообщение 🚀 " + randomUUID();
    const name = "данные-" + randomUUID().slice(0, 8) + ".txt";
    const bytes = Buffer.from("Файл " + randomUUID() + "\n" + text);
    const row = page.locator(".conversation-row").filter({hasText:title});
    const message = page.locator(".message-stack").getByText(text,{exact:true});
    const attachment = page.locator(".attachment-card").filter({hasText:name});
    const urls = [];
    const logs = [];
    const rotations = [];
    if (nest) {
      page.on("response", res => {
        if (res.status() >= 400 && res.url().includes("/api/nest/")) {
          console.info("BFF", res.request().method(), new URL(res.url()).pathname, res.status());
        }
      });
      page.on("console", event => logs.push(event.text()));
      page.on("request", req => {
        urls.push(req.url());
        if (req.url().endsWith("/auth/refresh")) rotations.push(req.method());
      });
    }
    await page.goto(origin);
    await page.locator('input[type="email"]').fill(email);
    if (!nest) assert.equal(await page.getByRole("button", {name:"Забыли пароль?"}).count(), 0);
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
    const { profileFlow } = await import("./profile-e2e.mjs");
    await profileFlow(page, nest, urls);
    if(nest) {
      const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
      const openProfile=async()=>{
        await page.locator("nav button:visible").filter({hasText:/^Профиль$/}).first().click();
        await page.locator(".settings-dialog").waitFor();
        if(page.viewportSize().width===390) await page.locator(".settings-dialog select:visible").first().selectOption("profile");
        else await page.getByRole("button",{name:"Раздел настроек: Профиль",exact:true}).click();
        await page.locator(".settings-dialog textarea").first().waitFor();
      };
      const uploadAvatar=buffer=>page.locator('.settings-dialog input[type="file"]').setInputFiles({
        name:randomUUID()+".png",mimeType:"image/png",buffer,
      });
      // Background sync may never go idle. Serialize only navigation with BFF rotation.
      const reloadScan=async()=>{
        const navigated=page.waitForEvent("framenavigated", frame=>frame===page.mainFrame());
        await page.evaluate(()=>{
          void navigator.locks.request("dchat-nest-refresh",()=>new Promise(resolve=>{
            window.addEventListener("pagehide",()=>resolve(true),{once:true});
            location.reload();
          }));
        });
        await navigated;
        await page.waitForLoadState("domcontentloaded");
      };
      const state=value=>page.locator('[data-scan="'+value+'"]').waitFor({timeout:15000});
      for(const width of [1400,390]){
        await page.setViewportSize({width,height:width===390?844:940});
        for(const avatar of [true,false]){
          if(avatar) await openProfile();
          else await row.click();
          const name=randomUUID()+".txt";
          await control("av-hold");
          try {
            if(avatar) await uploadAvatar(Buffer.concat([png,fixture()]));
            else {
              const picker=page.waitForEvent("filechooser");
              await page.getByRole("button",{name:"Прикрепить файл",exact:true}).click();
              await (await picker).setFiles({name,mimeType:"text/plain",buffer:Buffer.concat([Buffer.from(randomUUID()),fixture()])});
              await page.getByRole("button",{name:"Отправить файл",exact:true}).click();
            }
            await state("PENDING");
            assert.equal(await page.locator(".attachment-card").filter({hasText:name}).count(),0);
            await reloadScan();
            await state("PENDING");
          } finally {await control("av-normal")}
          await state("INFECTED");
          await reloadScan();
          await state("INFECTED");
          if(avatar){
            await openProfile();
            assert.equal(await page.getByText("Удалить фото").count(),0);
            await uploadAvatar(png);
            await state("CLEAN");
            await page.getByText("Удалить фото").click();
            await page.getByText("Удалить фото").waitFor({state:"detached"});
            await page.keyboard.press("Escape");
          } else {
            await row.click();
            assert.equal(await page.locator(".attachment-card").filter({hasText:name}).count(),0);
            await reloadScan();
          }
          console.log("AV",width,avatar?"avatar":"file","pending, reload, rejected, no premature publication OK");
        }
      }
      await page.setViewportSize({width:1400,height:940});
    }
    await row.click();
    await page.locator(".composer textarea").fill(text);
    await page.getByRole("button",{name:"Отправить сообщение",exact:true}).click();
    await message.waitFor();
    const picker = page.waitForEvent("filechooser");
    await page.getByRole("button",{name:"Прикрепить файл",exact:true}).click();
    await (await picker).setFiles({name, mimeType:"text/plain", buffer:bytes});
    await page.getByRole("button",{name:"Отправить файл",exact:true}).click();
    await attachment.waitFor();
    if (nest && process.argv.includes("--bootstrap")) {
      const { featureFlagsPreview } = await import("./flags-e2e.mjs");
      await featureFlagsPreview(page, row, message, urls);
    }
    if (nest && process.env.DCHAT_E2E_EXPIRE === "1") {
      // Stop workspace polling so it cannot renew the 15s session during the wait.
      await page.goto("about:blank");
      rotations.length = 0;
      await new Promise(resolve => setTimeout(resolve, 15500));
      await page.goto(origin);
      await row.waitFor();
      assert.deepEqual(rotations, ["POST"]);
    }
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
      const db=new PrismaClient();
      try{
        const check=async (fileName,expected)=>{
          const file=await db.mediaObject.findFirstOrThrow({where:{chatId,fileName,status:"AVAILABLE"}});
          assert.equal(await db.message.count({where:{chatId,mediaId:file.id}}),1);
          await stored(file,expected);
          for(const range of [false,true]){
            const data=await page.evaluate(async ({id,range})=>{
              const res=await fetch("/api/nest/media/"+id,{headers:range?{range:"bytes=1-9"}:{}});
              return {status:res.status,contentRange:res.headers.get("content-range"),bytes:[...new Uint8Array(await res.arrayBuffer())]};
            },{id:file.id,range});
            assert.equal(data.status,range?206:200);
            assert.equal(data.contentRange,range?"bytes 1-9/"+expected.length:null);
            sameBytes(Buffer.from(data.bytes),range?expected.subarray(1,10):expected);
          }
          return file.objectKey;
        };
        const desktopKey=await check(name,bytes);
        await page.setViewportSize({width:390,height:844});
        const mobileName="мобильный-"+randomUUID().slice(0,8)+".txt";
        const mobileBytes=Buffer.from("Мобильная проверка "+randomUUID());
        const chooser=page.waitForEvent("filechooser");
        await page.getByRole("button",{name:"Прикрепить файл",exact:true}).click();
        await (await chooser).setFiles({name:mobileName,mimeType:"text/plain",buffer:mobileBytes});
        await page.getByRole("button",{name:"Отправить файл",exact:true}).click();
        const card=page.locator(".attachment-card").filter({hasText:mobileName});
        await card.waitFor();
        await page.reload();
        await row.click();
        await card.waitFor();
        const mobileKey=await check(mobileName,mobileBytes);
        assert.notEqual(desktopKey,mobileKey);
        const status=await page.evaluate(async id=>(await fetch("/api/nest/chats/"+id,{
          method:"DELETE",headers:{"x-dchat-bff":"1"},
        })).status,chatId);
        assert.equal(status,200);
        await Promise.all([desktopKey,mobileKey].map(key=>cleaned(db,key)));
        assert.equal(await db.mediaObject.count({where:{chatId}}),0);
        await page.setViewportSize({width:1400,height:940});
        console.log("MinIO Chrome desktop and 390x844 attach, reload, SHA-256, range and cascade OK");
      }finally{await db.$disconnect()}
    } else {
      const actual = await attachment.evaluate(async link => {
        const response = await fetch(link.href);
        if (!response.ok) throw new Error("Cannot read attachment");
        return Array.from(new Uint8Array(await response.arrayBuffer()));
      });
      assert.deepEqual(Buffer.from(actual),bytes);
    }
    if (nest) {
      const cookie = (await page.context().cookies()).find(c => c.name === "dchat-nest-local");
      assert.ok(cookie?.httpOnly && cookie.sameSite === "Strict" && cookie.path === "/api/nest");
      const storageClean = await page.evaluate(async () => {
        const forbidden = /accessToken|refreshToken|dchat:nestjs:refresh-token|eyJ[\w-]+\.[\w-]+\./i;
        const read = req => new Promise((resolve, reject) => {
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        for (const { name } of await indexedDB.databases()) {
          const db = await read(indexedDB.open(name));
          try {
            for (const store of db.objectStoreNames) {
              const records = db.transaction(store).objectStore(store);
              const data = await Promise.all([read(records.getAllKeys()), read(records.getAll())]);
              if (forbidden.test(JSON.stringify(data))) return false;
            }
          } finally { db.close(); }
        }
        return !forbidden.test(JSON.stringify([localStorage, sessionStorage, document.cookie, history.state]));
      });
      assert.ok(storageClean);
      const forbidden = /accessToken|refreshToken|dchat:nestjs:refresh-token|eyJ[\w-]+\.[\w-]+\./i;
      assert.ok([...urls, ...logs].every(value => !forbidden.test(value) && !value.includes(cookie.value)));
      assert.ok(urls.every(value => !value.includes(":13301/")));
      assert.ok([...urls,...logs].every(value=>!/:1331[23]|:3310|objectKey|Dchat\.SafeFixture|:1900[012]|X-Amz-Credential|AWS4-HMAC-SHA256/i.test(value)));
      const api = origin + "/api/nest/auth/";
      const headers = { origin, "x-dchat-bff": "1" };
      const http = page.context().request;
      assert.equal((await http.post(api + "logout", {headers: {origin}})).status(), 403);
      assert.equal((await http.post(api + "logout", {headers: {...headers, origin:"https://other.invalid"}})).status(), 403);
      assert.equal((await http.post(api + "logout", {headers})).status(), 204);
      assert.equal((await http.get(api + "me")).status(), 401);
      const again = await http.post(api + "login", {headers, data: {
        email, password, organizationSlug: process.env.DCHAT_NEST_ORGANIZATION_SLUG,
      }});
      assert.equal(again.status(), 200);
      assert.ok(!("tokens" in await again.json()));
      assert.equal((await http.post(api + "sessions/revoke-all", {headers})).status(), 204);
      assert.equal((await http.get(api + "me")).status(), 401);
    }
    assert.deepEqual(errors,[]);
    console.log(nest ? "NestJS" : "Edge", "login, chat, text, file, reload, byte comparison OK");
    await page.close();
  }
  if (process.argv.includes("--bootstrap")) {
    const { overviewPreview } = await import("./overview-e2e.mjs");
    await overviewPreview(browser, email, password);
    const { clientPreview } = await import("./client-e2e.mjs");
    await clientPreview(browser,email,password);
    const clientsFinished = performance.now();
    const { pushPreview } = await import("./push-e2e.mjs");
    await nextLoginWindow(clientsFinished);
    await pushPreview(browser,email,password);
    const { approvalPreview } = await import("./approval-e2e.mjs");
    await approvalPreview(browser, email, password);
    const approvalFinished = performance.now();
    const { googlePreview, githubPreview } = await import("./google-e2e.mjs");
    await googlePreview(browser);
    await githubPreview(browser);
    const { recoveryPreview } = await import("./recovery-e2e.mjs");
    await nextLoginWindow(approvalFinished);
    await recoveryPreview(browser, email, password);
    const { realtimePreview } = await import("./realtime-e2e.mjs");
    await realtimePreview(browser);
  }
} finally {
  await browser.close();
}
