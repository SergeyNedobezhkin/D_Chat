import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";

const origin = "http://localhost:13300";
const api = origin+"/api/nest";
const path = api+"/admin/overview";
const organizationSlug = process.env.DCHAT_NEST_ORGANIZATION_SLUG;
const button = (page,name)=>page.getByRole("button",{name,exact:true});

export async function overviewPreview(browser,ownerEmail,password) {
  assert.equal(process.env.DCHAT_AUTH_SECRET,"integration-only-secret-for-disposable-services");
  const db=new PrismaClient();
  try {
    const {id:tenantId}=await db.tenant.findUniqueOrThrow({where:{slug:organizationSlug}});
    for(const role of ["OWNER","ADMIN","EMPLOYEE"]){
      const ctx=await browser.newContext({viewport:{width:1366,height:900}});
      const email=role==="OWNER"?ownerEmail:randomUUID()+"@example.test";
      const secret=role==="OWNER"?password:randomUUID();
      const page=await ctx.newPage();
      const requests=[];
      page.on("request",r=>requests.push(r.url()));
      const loaded=()=>page.waitForResponse(r=>r.url()===path&&r.status()===200);
      const heading=page.getByRole("heading",{name:"Последние события"});
      try {
        if(role!=="OWNER") await db.user.create({data:{tenantId,email,displayName:role,
          roles:[role],status:"ACTIVE",passwordHash:await argon2.hash(secret)}});
        const login=await ctx.request.post(api+"/auth/login",{headers:{origin,"x-dchat-bff":"1"},
          data:{organizationSlug,email,password:secret}});
        assert.equal(login.status(),200);
        if(role==="EMPLOYEE"){
          assert.equal((await ctx.request.get(path)).status(),403);
          assert.equal((await ctx.request.get(api+"/admin/chats")).status(),403);
          await page.goto(origin+"/admin");
          await page.waitForURL(origin+"/");
          assert.ok(!requests.includes(path));
          continue;
        }
        if(role==="OWNER"){
          await page.route(path,r=>r.fulfill({status:500,json:{message:"test"}}),{times:1});
          await page.goto(origin+"/admin");
          await page.getByRole("alert").waitFor();
        }
        const first=loaded();
        if(role==="OWNER") await button(page,"Повторить загрузку").click();
        else await page.goto(origin+"/admin");
        const response=await first;
        assert.match(response.headers()["cache-control"],/no-store/);
        const {overview}=await response.json();
        await heading.waitFor();
        assert.equal(await button(page,"Обзор").getAttribute("aria-current"),"page");
        assert.equal(await page.locator("dd").count(),8);
        assert.deepEqual(await page.locator("dd").allTextContents(),
          ["usersActive","usersInvited","usersSuspended","usersRevoked","chatsTotal","messages24h","invitesPending","reportsOpen"]
            .map(key=>overview.counts[key].toLocaleString("ru-RU")));
        assert.equal(overview.featureFlags.length,3);
        assert.ok(overview.recentAudit.length>0&&overview.recentAudit.length<=6);
        for(const flag of overview.featureFlags) await page.getByText(flag.name,{exact:true}).waitFor();
        for(const event of overview.recentAudit) await page.getByText(event.action,{exact:true}).first().waitFor();
        assert.equal(await page.getByText(/Запись недоступна на этом стенде/).count(),2);
        assert.equal(await button(page,"Чаты").count(),1);
        const fits=()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
          [...document.querySelectorAll("dd,dt,h2")].every(el=>el.scrollWidth<=el.clientWidth+1));
        assert.ok(await fits());
        const reload=loaded();
        await page.reload();
        await reload;
        await heading.waitFor();
        await page.setViewportSize({width:390,height:844});
        assert.ok(await fits());
        const refresh=button(page,"Обновить");
        await refresh.focus();
        assert.ok(await refresh.evaluate(el=>document.activeElement===el));
        await page.route(path,r=>r.fulfill({status:500,json:{}}),{times:1});
        await refresh.press("Enter");
        await page.getByRole("alert").waitFor();
        assert.equal(await page.locator("dd").count(),0);
        const retry=loaded();
        await button(page,"Повторить загрузку").click();
        await retry;
        await heading.waitFor();
        // Simulate transport completing after cancellation. A normal fetch would reject.
        await page.evaluate(({path,overview})=>{
          const original=window.fetch;
          const state={count:0,aborted:false};
          window.delayedOverview=state;
          window.fetch=(url,init)=>{
            if(new URL(url,location.href).href!==path) return original(url,init);
            state.count++;
            init.signal.addEventListener("abort",()=>{state.aborted=true;},{once:true});
            return new Promise(resolve=>{
              state.release=()=>resolve(Response.json({overview:{...overview,recentAudit:[]}}));
            });
          };
          state.restore=()=>{window.fetch=original;};
        },{path,overview});
        await refresh.evaluate(b=>{b.click();b.click();});
        await page.getByText("Загружаем сводку…").waitFor();
        await page.waitForFunction(()=>window.delayedOverview.count===1);
        await button(page,"Аудит").click();
        await page.waitForFunction(()=>window.delayedOverview.aborted);
        assert.equal(await page.evaluate(()=>{
          window.delayedOverview.restore();
          return window.delayedOverview.count;
        }),1);
        const fresh=loaded();
        await button(page,"Обзор").click();
        await fresh;
        await heading.waitFor();
        await page.evaluate(async()=>{
          window.delayedOverview.release();
          delete window.delayedOverview;
          await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
        });
        assert.equal(await page.getByText("Событий пока нет").count(),0);
        await page.getByText(overview.recentAudit[0].action,{exact:true}).first().waitFor();
        await page.route(path,r=>r.fulfill({json:{overview:{...overview,recentAudit:[],
          counts:{...overview.counts,usersActive:Number.MAX_SAFE_INTEGER}}}}),{times:1});
        await refresh.click();
        await page.getByText("Событий пока нет").waitFor();
        assert.ok(await fits());
        for(const [section,suffix] of [["Жалобы","admin/reports"],["Приглашения","invitations"],
          ["Пользователи","admin/users"],["Функции","admin/feature-flags"],["Аудит","admin/audit"]]){
          const target=page.waitForResponse(r=>r.url().split("?")[0]===api+"/"+suffix&&r.status()===200);
          await button(page,section).click();
          await target;
        }
        assert.ok(!requests.some(url=>url.includes("/api/admin/overview")||url.includes("/admin/chats")));
        const { adminChatsPreview } = await import("./admin-chats-e2e.mjs");
        await adminChatsPreview(page,db,tenantId,email);
        assert.ok(!requests.some(url=>url.includes("/api/admin/chats")));
      } finally {await ctx.close();}
    }
    console.log("NestJS overview OWNER, ADMIN, denied employee, refresh, stale, navigation and mobile OK");
  } finally {await db.$disconnect();}
}
