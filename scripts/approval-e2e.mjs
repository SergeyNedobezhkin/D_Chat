import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { googleFixture } from "../apps/api/test/google-fixture.mjs";
import { githubFixture } from "../apps/api/test/github-fixture.mjs";

const origin = "http://localhost:13300";
const api = origin+"/api/nest";
const headers = {origin,"x-dchat-bff":"1"};
const organizationSlug = process.env.DCHAT_NEST_ORGANIZATION_SLUG;
const button = (page,name) => page.getByRole("button",{name,exact:true});
const appCookie = async ctx => (await ctx.cookies()).find(c=>c.name==="dchat-nest-local");

export async function approvalPreview(browser,email,password) {
  const admin = await browser.newContext();
  const panel = await admin.newPage();
  const logs = [];
  const secrets = [];
  let step = "admin";
  const observe = page => {
    page.setDefaultTimeout(20000);
    page.on("console",m=>logs.push(m.text()));
    page.on("pageerror",e=>logs.push(e.message));
  };
  observe(panel);
  const users = api+"/admin/users";
  const verifyStorage = async page => {
    const trace = await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.cookie,history.state,location.href]));
    const all = trace+JSON.stringify(logs);
    assert.ok(!secrets.some(value=>value && all.includes(value)));
    assert.doesNotMatch(all,/accessToken|refreshToken|fixture-access-|github-fixture-|code_verifier|eyJ[\w-]+\.[\w-]+\./);
  };
  try {
    assert.equal((await admin.request.post(api+"/auth/login",{headers,data:{email,password,organizationSlug}})).status(),200);
    secrets.push((await appCookie(admin)).value);
    const local = randomUUID()+"@example.test";
    const registration = await admin.request.post(api+"/auth/register",{headers,data:{
      organizationSlug,email:local,password:randomUUID(),clientNonce:randomUUID(),displayName:"Local",
    }});
    assert.equal(registration.status(),202);
    await panel.goto(origin+"/admin");
    await button(panel,"Пользователи").click();
    const status = panel.getByLabel("Статус",{exact:true});
    await status.selectOption("INVITED");
    const row = panel.locator("article").filter({hasText:local});
    await row.waitFor();
    assert.equal(await button(row,"Одобрить").count(),0);
    assert.ok(await row.locator("select").isDisabled());
    const [target] = (await (await admin.request.get(users+"?q="+encodeURIComponent(local))).json()).users;
    const patch = extra => admin.request.patch(users+"/"+target.id,{headers:extra,maxRetries:1,data:{status:"ACTIVE"}});
    assert.equal((await patch(headers)).status(),409);
    assert.equal((await patch({origin})).status(),403);
    assert.equal((await patch({...headers,origin:"https://other.invalid"})).status(),403);
    await status.selectOption("pending");
    await panel.getByText("Нет заявок на одобрение").waitFor();
    assert.equal(await row.count(),0);
    for(const [provider,undotted] of [["google",false],["github",false],["github",true]]){
      step = provider;
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      observe(page);
      const github = provider==="github";
      const label = github?"GitHub":"Google";
      const fixture = github?githubFixture:googleFixture;
      const address = randomUUID()+"@example.test";
      const sub = github?BigInt("0x"+randomUUID().replaceAll("-","")).toString():randomUUID();
      try {
        await fixture({enabled:true,policy:"required",undotted});
        await page.route(github?"https://github.com/**":"https://accounts.google.com/**",async route=>{
          const query = new URL(route.request().url()).searchParams;
          if(github) assert.equal(query.get("client_id"),undotted?"Ov23li12345678901234":"Iv1.8a61f9b3a7aba766");
          const challenge = query.get("code_challenge");
          const code = await fixture(github ? {profile:{id:sub,name:'Тест '+label},emails:[{primary:true,verified:true,email:address}],challenge}
            : {profile:{sub,email:address,name:'Тест '+label,email_verified:true},nonce:query.get("nonce"),challenge});
          const callback = new URL(api+"/auth/oauth/"+provider+"/callback");
          const state = query.get("state");
          callback.searchParams.set("state",state);
          callback.searchParams.set("code",code);
          secrets.push(state,code);
          await route.fulfill({contentType:"text/html",body:"<script>location.replace("+JSON.stringify(callback.href)+")</script>"});
        });
        await page.goto(origin);
        const signIn = page.getByRole("button",{name:new RegExp(label)});
        await signIn.click();
        await page.locator(".welcome-access-pending").waitFor();
        assert.ok(!await appCookie(ctx));
        assert.equal((await ctx.request.get(users)).status(),401);

        await button(panel,"Найти").click();
        const candidate = panel.locator("article").filter({hasText:address});
        await candidate.getByText(label,{exact:true}).waitFor();
        await candidate.getByText("Тест "+label,{exact:true}).waitFor();
        assert.equal(await candidate.count(),1);
        const action = button(candidate,"Одобрить");
        let attempts = 0;
        const statuses = [];
        const count = req => {
          if (req.method()==="PATCH" && req.url().startsWith(users+"/")) attempts++;
        };
        const record = res => {
          if (res.request().method()==="PATCH" && res.url().startsWith(users+"/")) statuses.push(res.status());
        };
        panel.on("response",record);
        panel.on("request",count);
        await panel.route(users+"/*",route=>route.fulfill({status:503}),{times:1});
        panel.once("dialog",dialog=>dialog.dismiss());
        await action.click();
        assert.equal(attempts,0);
        panel.on("dialog",confirm);
        function confirm(dialog) { return dialog.accept(); }
        await action.click();
        await panel.getByText(/Не удалось сохранить изменение/).waitFor();
        const response = panel.waitForResponse(r=>r.status()!==401 && r.request().method()==="PATCH" && r.url().startsWith(users+"/"));
        await action.click();
        step = "response";
        const approved = await response;
        assert.equal(approved.status(),200);
        assert.deepEqual(approved.request().postDataJSON(),{approve:"oauth"});
        assert.ok(!await approved.headerValue("set-cookie"));
        assert.match(approved.headers()["cache-control"]??"",/no-store/);
        assert.doesNotMatch(await approved.text(),/subject|tokenVersion|passwordHash|accessToken|refreshToken/);
        step = "notice";
        await panel.getByText(/Заявка одобрена/).waitFor();
        await panel.getByText("Нет заявок на одобрение").waitFor();
        assert.equal(await candidate.count(),0);
        assert.deepEqual(statuses, statuses.includes(401) ? [503,401,200] : [503,200]);
        assert.equal(attempts,statuses.length);
        panel.off("response",record);
        panel.off("dialog",confirm);
        panel.off("request",count);
        assert.ok(!await appCookie(ctx));
        step = "return";
        await button(page,"Вернуться ко входу").click();
        step = "login";
        const finished = page.waitForResponse(r=>r.request().isNavigationRequest() && r.url()===origin+"/");
        const authenticated = page.waitForResponse(r => r.url() === api+"/auth/me" && r.status() === 200);
        const [, , me] = await Promise.all([signIn.click(),finished.then(res=>assert.equal(res.status(),200)),authenticated]);
        // Wait for the redirected document to consume the new session before reloading.
        assert.equal((await me.json()).email,address);
        step = "reload";
        const cookie = await appCookie(ctx);
        assert.ok(cookie?.httpOnly && cookie.sameSite==="Strict" && cookie.path==="/api/nest");
        secrets.push(cookie.value);
        await page.reload();
        assert.equal((await (await ctx.request.get(api+"/auth/me")).json()).email,address);
        assert.equal((await ctx.request.get(users+"?approval=pending")).status(),403);
        const adminMe = await admin.request.get(api+"/auth/me");
        if (adminMe.status()===401) {
          assert.equal((await admin.request.post(api+"/auth/refresh",{headers})).status(),200);
        }
        assert.equal((await (await admin.request.get(api+"/auth/me")).json()).email,email);
        await verifyStorage(page);
        await verifyStorage(panel);
        console.log("Approval",label,undotted?"Ov23li":"default","pending, confirmation, retry, login, reload and RBAC OK");
      } finally {
        await ctx.close();
        await fixture({enabled:true,policy:"automatic",undotted:false});
      }
    }
  } catch (error) {
    // Playwright transport errors may include a full Cookie header in their call log.
    const frame = error.stack?.match(/approval-e2e\.mjs:\d+:\d+/)?.[0];
    throw new Error("Approval E2E failed at "+step+" "+frame+" ("+(error.code ?? error.name)+")");
  } finally {await admin.close();}
}
