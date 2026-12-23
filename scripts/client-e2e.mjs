import assert from "node:assert/strict";
import { randomUUID as uuid } from "node:crypto";
import { PrismaClient } from "@prisma/client";

const origin="http://localhost:13300", api=origin+"/api/nest";
const headers={origin,"x-dchat-bff":"1"};
const button=(page,name)=>page.getByRole("button",{name,exact:true});
const fits=async page=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));

export async function clientPreview(browser,email,password){
  assert.equal(process.env.DCHAT_AUTH_SECRET,"integration-only-secret-for-disposable-services");
  const db=new PrismaClient();
  const desktop={width:1400,height:940},mobile={width:390,height:844};
  const manager=await browser.newPage({viewport:desktop});
  const guest=await browser.newPage({viewport:mobile});
  const invalid=await browser.newPage({viewport:desktop});
  const organizationSlug=process.env.DCHAT_NEST_ORGANIZATION_SLUG;
  const customer=uuid()+"@example.test", observations=[];
  for(const page of [manager,guest,invalid]){
    page.setDefaultTimeout(45000);
    page.on("console",event=>observations.push(event.text()));
    page.on("request",r=>observations.push(r.url().split("#")[0]));
  }
  const admin=manager.context().request;
  async function call(ctx,path,data,status,method="POST"){
    const response=await ctx.fetch(api+path,{method,headers,data});
    assert.equal(response.status(),status,method+" "+path+" HTTP "+response.status());
    assert.match(response.headers()["cache-control"],/no-store/);
    return response;
  }
  const fresh=ctx=>call(ctx,"/auth/refresh",undefined,200);
  const flag=enabled=>call(admin,"/admin/feature-flags/external_guests",{enabled},200,"PATCH");
  const fill=async page=>{
    await page.locator('input[autocomplete="name"]').fill("Гость ✨");
    await page.locator('input[autocomplete="new-password"]').fill(uuid());
    assert.equal(page.url(),origin+"/invite");
    await button(page,"Принять приглашение").click();
  };
  const create=async viewport=>{
    await manager.setViewportSize(viewport);
    await manager.goto(origin);
    if(viewport===desktop) await button(manager,"Открыть DChat").click();
    const open=button(manager,"Новый чат");
    // The toolbar appears before the workspace request has finished.
    await manager.locator(".conversation-row").first().waitFor();
    await open.waitFor();
    assert.ok(await open.isEnabled());
    await open.focus();
    await open.press("Enter");
    const title="Встреча 雪 "+uuid().slice(0,8);
    await manager.locator("#new-chat-name").fill(title);
    const toggle=manager.getByRole("checkbox",{name:/Клиентский чат/});
    await toggle.focus();
    await toggle.press("Space");
    assert.ok(await toggle.isChecked());
    await fits(manager);
    const field=manager.getByLabel("Email для приглашения");
    await field.fill(customer);
    await field.press("Enter");
    const created=manager.waitForResponse(r=>r.url()===api+"/chats"&&r.status()===201);
    await button(manager,"Создать чат").click();
    const {chat}=await (await created).json();
    assert.equal(chat.scope,"EXTERNAL");
    const link=manager.getByLabel("Ссылка приглашения для "+customer);
    await link.waitFor();
    await fits(manager);
    return {title,id:chat.id,url:await link.inputValue()};
  };
  const enter=async (row,existing)=>{
    await guest.goto(row.url);
    if(existing){
      await button(guest,"Принять").click();
    }else await fill(guest);
    const success=guest.getByRole("link",{name:/Открыть DChat/});
    await success.waitFor();
    assert.equal(guest.url(),origin+"/invite");
    await guest.goto(origin);
    if(!existing) await button(guest,"Открыть DChat").click();
    const entry=guest.locator(".conversation-row").filter({hasText:row.title});
    await entry.click();
    await guest.locator(".chat-identity").getByText("CLIENT · EXTERNAL").waitFor();
    await fits(guest);
    for(const name of ["Новый чат","Контакты","Добавить участника"]) assert.equal(await button(guest,name).count(),0);
    const text="Проверка "+uuid();
    await guest.locator(".composer textarea").fill(text);
    const sent=guest.waitForResponse(r=>r.request().method()==="POST"&&
      r.url()===api+"/chats/"+row.id+"/messages"&&r.status()===201);
    await button(guest,"Отправить сообщение").click();
    await sent;
    const message=guest.locator(".message-stack").getByText(text,{exact:true});
    await message.waitFor();
    await guest.reload();
    await entry.click();
    await message.waitFor();
    const token=row.url.split("#token=")[1];
    assert.equal(token.length,43);
    assert.ok(!observations.some(value=>value.includes(token)));
    assert.ok(await guest.evaluate(value=>!JSON.stringify([localStorage,sessionStorage,history.state,document.cookie]).includes(value),token));
  };
  try{
    await call(admin,"/auth/login",{email,password,organizationSlug},200);
    const first=await create(desktop);
    await enter(first,false);
    console.log("CLIENT desktop manager, mobile guest local, reload OK");
    const second=await create(mobile);
    const ctx=guest.context().request;
    await fresh(ctx);
    const {id:tenantId}=await db.tenant.findUniqueOrThrow({where:{slug:organizationSlug}});
    const internal=await db.chat.findFirstOrThrow({where:{tenantId,type:"GROUP"}});
    for(const path of ["/admin/overview","/contacts","/users/search?q=test","/chats/"+internal.id,"/chats/"+second.id]){
      await call(ctx,path,undefined,403,"GET");
    }
    const foreign=uuid();
    await db.tenant.create({data:{id:foreign,slug:foreign,name:"Изоляция"}});
    try {
      const creator=await db.user.create({data:{tenantId:foreign,roles:["OWNER"],status:"ACTIVE",email:uuid()+"@example.test",displayName:"Manager"}});
      const row=await db.chat.create({data:{tenantId:foreign,createdById:creator.id,type:"CLIENT",scope:"EXTERNAL",title:uuid()}});
      await call(ctx,"/chats/"+row.id,undefined,403,"GET");
    } finally {await db.tenant.delete({where:{id:foreign}});}
    await guest.setViewportSize(desktop);
    await enter(second,true);
    console.log("CLIENT mobile manager, desktop guest existing, denied actions OK");
    const issue=async(status=201)=>call(admin,"/invitations",{chatId:first.id,email:uuid()+"@example.test"},status);
    await fresh(admin);
    const pending=(await (await issue()).json()).invitation;
    await flag(false);
    await issue(403);
    await invalid.goto(pending.inviteUrl);
    await fill(invalid);
    await invalid.getByRole("alert").filter({hasText:"отключены"}).waitFor();
    await fresh(admin);
    await flag(true);
    await call(admin,"/invitations/"+pending.id,undefined,200,"DELETE");
    await button(invalid,"Принять приглашение").click();
    await invalid.getByText("Приглашение недоступно",{exact:true}).waitFor();
    const expired=(await (await issue()).json()).invitation;
    await db.invitation.update({where:{id:expired.id,tenantId},data:{expiresAt:new Date(0)}});
    await invalid.goto(origin);
    await invalid.goto(expired.inviteUrl);
    await fill(invalid);
    await invalid.getByText("Приглашение недоступно",{exact:true}).waitFor();
    console.log("CLIENT flag off, retry, revoked and expired invite OK");
  }finally{
    await Promise.all([manager.close(),guest.close(),invalid.close(),db.$disconnect()]);
  }
}
