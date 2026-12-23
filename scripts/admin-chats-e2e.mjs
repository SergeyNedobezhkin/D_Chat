import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const path="http://localhost:13300/api/nest/admin/chats";
const match=path+"?*";
const button=(page,name)=>page.getByRole("button",{name,exact:true});

export async function adminChatsPreview(page,db,tenantId,email) {
  const {id:createdById}=await db.user.findFirstOrThrow({where:{tenantId,email}});
  const prefix="Поиск_"+randomUUID();
  const long=prefix+"Я".repeat(140);
  const items=Array.from({length:34},(_,index)=>({
    id:randomUUID(),tenantId,createdById,createdAt:new Date(Date.now()+5000-index),
    type:index===0?"DIRECT":index===1?"CLIENT":"GROUP",
    scope:index===1?"EXTERNAL":"INTERNAL",
    title:index===0?null:index===1?long:prefix+" "+index,
  }));
  await db.chat.createMany({data:items});
  try {
    const cards=page.locator("article");
    const more=button(page,"Загрузить ещё");
    const refresh=button(page,"Обновить");
    const search=page.getByRole("searchbox",{name:"Название чата"});
    const fits=()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
      [...document.querySelectorAll("article h2, article dd")].every(el=>el.scrollWidth<=el.clientWidth+1));
    const read=async(action,query={})=>{
      const loaded=page.waitForResponse(r=>r.url().startsWith(path+"?")&&r.status()===200);
      await action();
      const response=await loaded;
      assert.equal(response.request().method(),"GET");
      assert.deepEqual(Object.fromEntries(new URL(response.url()).searchParams),{limit:"30",...query});
      const result=await response.json();
      await page.locator('section[aria-busy="false"]').filter({has:search}).waitFor();
      return result;
    };
    await page.setViewportSize({width:1366,height:900});
    await page.reload();
    await page.getByRole("heading",{name:"Последние события"}).waitFor();
    await page.route(match,r=>r.fulfill({status:500,json:{}}),{times:1});
    await button(page,"Чаты").click();
    await page.getByRole("alert").waitFor();
    const first=await read(()=>button(page,"Повторить").click());
    assert.equal(first.chats.length,30);
    assert.ok(first.cursor);
    assert.equal(first.chats[0].title,null);
    assert.equal(first.chats[0].memberCount,0);
    assert.equal(await cards.count(),30);
    await page.getByText("Без названия",{exact:true}).first().waitFor();
    await page.getByText(long,{exact:true}).waitFor();
    assert.ok(await fits());
    assert.equal(await cards.locator("button,a").count(),0);
    const second=await read(()=>more.click(),{cursor:first.cursor});
    assert.equal(second.cursor,null);
    assert.equal(await cards.count(),30+second.chats.length);
    assert.equal(await more.count(),0);
    await page.setViewportSize({width:390,height:844});
    assert.ok(await fits());
    await search.fill(prefix);
    assert.ok(await search.evaluate(el=>document.activeElement===el));
    const filtered=await read(()=>search.press("Enter"),{q:prefix});
    assert.ok(filtered.cursor);
    await read(()=>page.getByLabel("Тип чата",{exact:true}).selectOption("CLIENT"),{q:prefix,type:"CLIENT"});
    const only=await read(()=>page.getByLabel("Область чата",{exact:true}).selectOption("EXTERNAL"),
      {q:prefix,type:"CLIENT",scope:"EXTERNAL"});
    assert.deepEqual(only.chats.map(row=>row.id),[items[1].id]);
    assert.equal(await cards.count(),1);
    assert.equal(await more.count(),0);
    await search.fill("missing");
    await read(()=>button(page,"Найти").click(),{q:"missing",type:"CLIENT",scope:"EXTERNAL"});
    await page.getByText("По этим условиям чаты не найдены").waitFor();
    await read(()=>button(page,"Сбросить").click());
    assert.equal(await search.inputValue(),"");
    await page.route(match,r=>r.abort(),{times:1});
    await refresh.click();
    await page.getByRole("alert").waitFor();
    assert.equal(await cards.count(),0);
    await read(()=>button(page,"Повторить").click());

    // Hold a response past cancellation even if the transport ignores AbortSignal.
    await page.evaluate(path=>{
      const original=window.fetch;
      window.fetch=(url,init)=>{
        if(!new URL(url,location.href).href.startsWith(path+"?")) return original(url,init);
        window.fetch=original;
        window.pendingCatalog={signal:init.signal};
        return new Promise(resolve=>{
          window.pendingCatalog.release=()=>resolve(Response.json({chats:[],cursor:null}));
        });
      };
    },path);
    await refresh.click();
    await page.getByText("Загружаем чаты…").waitFor();
    await page.waitForFunction(()=>window.pendingCatalog?.release);
    await search.fill(prefix);
    const current=await read(()=>search.press("Enter"),{q:prefix});
    await page.evaluate(async()=>{
      if(!window.pendingCatalog.signal.aborted) throw Error("missing cancellation");
      window.pendingCatalog.release();
      delete window.pendingCatalog;
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
    });
    assert.equal(await cards.count(),30);
    await page.route(match,r=>r.fulfill({json:{chats:[{...current.chats[0],memberCount:Number.MAX_SAFE_INTEGER}],cursor:null}}),{times:1});
    await more.click();
    await page.getByText(Number.MAX_SAFE_INTEGER.toLocaleString("ru-RU"),{exact:true}).waitFor();
    assert.equal(await cards.count(),30);
    assert.equal(await more.count(),0);
    assert.ok(await fits());
    console.log("NestJS admin chats filters, cursor, retry, stale, dedup and mobile OK");
  } finally {
    await db.chat.deleteMany({where:{tenantId,id:{in:items.map(item=>item.id)}}});
  }
}
