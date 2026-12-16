import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";

export async function recoveryPreview(browser, email, password) {
  const origin = "http://localhost:13300";
  const api = origin + "/api/nest/auth/";
  const headers = { origin, "x-dchat-bff": "1" };
  const organizationSlug = process.env.DCHAT_NEST_ORGANIZATION_SLUG;
  const mail = process.env.DCHAT_TEST_MAIL_BASE_URL;
  assert.equal(mail, "http://127.0.0.1:3025");
  const db = new PrismaClient();
  const old = await browser.newPage();
  const page = await browser.newPage();
  const http = old.context().request;
  const button = name => page.getByRole("button",{name,exact:true});
  const field = type => page.locator('input[type="' + type + '"]');
  const logs = [];
  const errors = [];
  page.on("console", e => logs.push(e.text()));
  page.on("pageerror", e => errors.push(e.name));
  page.on("request", r => {
    logs.push(r.url().split("#")[0], r.headers().referer ?? "");
    if (r.url() !== api+"recovery/reset") logs.push(r.postData() ?? "");
  });
  const clean = async token => {
    assert.ok(!page.url().includes(token) && !page.url().includes("#reset"));
    assert.ok(!logs.some(v => v.includes(token)));
    assert.ok(!(await page.context().cookies()).some(c=>c.value.includes(token)));
    assert.ok(await page.evaluate(async value => {
      const read = req => new Promise((resolve,reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const data = [history.state,document.referrer,localStorage,sessionStorage,document.cookie];
      for(const {name} of await indexedDB.databases()){
        const db = await read(indexedDB.open(name));
        try {
          for(const store of db.objectStoreNames) {
            const rows = db.transaction(store).objectStore(store);
            data.push(...await Promise.all([read(rows.getAllKeys()),read(rows.getAll())]));
          }
        } finally { db.close(); }
      }
      return !JSON.stringify(data).includes(value);
    },token));
  };
  async function requestLink(address) {
    await page.goto(origin);
    await button("Забыли пароль?").click();
    await field("email").fill(address);
    await button("Получить ссылку").click();
    await page.getByText(/Если восстановление для этого аккаунта доступно/).waitFor();
    for(let i=0;i<60;i++){
      const {messages} = await (await fetch(mail+"/messages")).json();
      const message = messages.find(m=>m.to.includes(address) && m.text.includes("#reset="));
      if(message){
        const token = message.text.match(/#reset=([\w-]{43})/)[1];
        const secretHash = createHash("sha256").update(token).digest("hex");
        if ((await db.passwordRecovery.findUnique({where:{secretHash}}))?.sentAt) {
          assert.ok(message.text.includes(origin+"/#reset="+token));
          return {token,secretHash};
        }
      }
      await delay(100);
    }
    assert.fail("Recovery link unavailable");
  }
  async function open(token) {
    await page.goto(origin+"/#reset="+token);
    await button("Сохранить пароль").waitFor();
    await clean(token);
  }
  async function change(token, value, status) {
    await open(token);
    await field("password").fill(value);
    const response = page.waitForResponse(r=>r.url()===api+"recovery/reset");
    await button("Сохранить пароль").click();
    const res = await response;
    assert.equal(res.status(),status);
    assert.ok(!await res.headerValue("set-cookie"));
    if(status===204) assert.equal((await res.body()).length,0);
    await page.getByText(status===204?"Пароль изменён":"Ссылка недействительна или устарела",{exact:true}).waitFor();
    await clean(token);
    assert.ok(!(await page.context().cookies()).some(c=>c.name.includes("nest")));
  }

  let fixture;
  try {
    await page.goto(origin);
    await button("Забыли пароль?").click();
    await page.route(api+"recovery/request",r=>r.fulfill({status:503}));
    await field("email").fill(email);
    await button("Получить ссылку").click();
    await page.getByText(/Восстановление временно недоступно/).waitFor();
    await page.unroute(api+"recovery/request");
    fixture = await db.user.create({data:{
      tenantId:organizationSlug,email:randomUUID()+"@example.test",displayName:"Expiry",
      status:"ACTIVE",passwordHash:await argon2.hash(randomUUID()),
    }});
    const expired = await requestLink(fixture.email);
    await db.passwordRecovery.update({where:{secretHash:expired.secretHash,userId:fixture.id},data:{expiresAt:new Date(0)}});
    await change(expired.token,randomUUID(),400);

    const {token} = await requestLink(email);
    await open(token);
    await page.reload();
    await button("Забыли пароль?").waitFor();
    await clean(token);
    const login = (ctx,value) => ctx.post(api+"login",{headers,data:{email,password:value,organizationSlug}});
    assert.equal((await login(http,password)).status(),200);
    await old.goto(origin);
    assert.equal((await http.get(api+"me")).status(),200);
    const next = randomUUID();
    await change(token,next,204);
    assert.equal((await http.get(api+"me")).status(),401);
    assert.equal((await http.post(api+"refresh",{headers})).status(),401);
    await button("Вернуться ко входу").click();
    await button("Забыли пароль?").waitFor();
    await change(token,randomUUID(),400);
    await button("Вернуться ко входу").click();
    await button("Забыли пароль?").waitFor();
    assert.equal((await login(page.context().request,password)).status(),401);
    await field("email").fill(email);
    await field("password").fill(next);
    const loginResult = page.waitForResponse(r=>r.url()===api+"login");
    await field("password").press("Enter");
    assert.equal((await loginResult).status(),200);
    assert.equal((await page.context().request.get(api+"me")).status(),200);
    assert.ok((await page.context().cookies()).some(c=>c.name.includes("nest") && c.httpOnly && c.sameSite==="Strict"));
    await clean(token);
    assert.deepEqual(errors,[]);
    console.log("Recovery temporary error, expiry, fragment, reload, reset, stale session, replay and explicit login OK");
  } finally {
    if(fixture) await db.user.delete({where:{id:fixture.id}});
    await db.$disconnect();
    await page.close();
    await old.close();
  }
}
