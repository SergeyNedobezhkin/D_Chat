import { waitScan } from "./minio-check.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID as uuid, createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";

assert.equal(process.env.DCHAT_AUTH_SECRET,"integration-only-secret-for-disposable-services");
const db=new PrismaClient();
const base=process.env.DCHAT_TEST_API_BASE_URL ?? "http://127.0.0.1:3001/api/v1";
const tenantId=uuid(), foreign=uuid(), password=uuid();
const address=()=>uuid()+"@example.test";
let ip=1;
async function api(path,token,body,expected=200,method=body?"POST":"GET"){
  const res=await fetch(base+path,{method,headers:{
    "x-forwarded-for":"198.18.12."+ip++, ...(token?{authorization:"Bearer "+token}:{}),
    ...(body?{"content-type":"application/json"}:{})},body:JSON.stringify(body)});
  const data=await res.json().catch(()=>({}));
  assert.ok([expected].flat().includes(res.status),method+" "+path+" "+res.status+" "+(data.code??""));
  assert.doesNotMatch(JSON.stringify(data),/passwordHash|tokenVersion|tokenHash|objectKey|PrismaClient|stackTrace/);
  return {data,status:res.status};
}
const preferences=id=>"/conversations/"+id+"/notification-preferences";

// Compare all fields in both fixtures without printing session hashes on failure.
async function state(client=db){
  const where={tenantId:{in:[tenantId,foreign]}};
  const snapshot={};
  for(const name of ["conversationNotificationPreference","chatMember","auditLog","outboxEvent","refreshToken","user"]){
    const rows=await client[name].findMany({where});
    const sorted=rows.map(row=>JSON.stringify(row)).sort();
    snapshot[name]=createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
  }
  return snapshot;
}

// The relay publishes earlier fixture events asynchronously. Require successful
// delivery before taking the baseline, then compare every field without retries.
async function waitForFixtureDelivery(){
  const where={tenantId:{in:[tenantId,foreign]},status:{not:"PUBLISHED"}};
  for(let i=0;i<200;i++){
    if(await db.outboxEvent.count({where})===0) return;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.fail("Fixture outbox events were not published");
}

async function denied(id,token,status=404){
  await waitForFixtureDelivery();
  const before=await state();
  for(const method of ["GET","PATCH","DELETE"]){
    const body=method==="PATCH"?{mode:"all"}:undefined;
    const {data}=await api(preferences(id),token,body,status,method);
    if(status===404) assert.equal(data.code,"CONVERSATION_NOT_FOUND");
    assert.ok(!("preferences" in data));
    assert.deepEqual(await state(),before);
  }
}

const key="external_guests";
const chat=id=>"/chats/"+id;
const invite="/invitations";
const secret=row=>new URLSearchParams(new URL(row.inviteUrl).hash.slice(1)).get("token");
const local=row=>({token:secret(row),clientNonce:uuid(),mode:"local",displayName:"Покупатель Ω",password});
const redeem=(input,status,token)=>api(invite+"/accept",token,input,status);
const send=(token,id,fields={},expected=201)=>api(chat(id)+"/messages",token,{clientMessageId:uuid(),text:"Привет 🌎 "+uuid(),...fields},expected);
const audit=(action,resourceId)=>db.auditLog.count({where:{tenantId,action,resourceId}});

test("CLIENT customer boundary on isolated tenants",async t=>{
  t.after(async()=>{
    try {await db.tenant.deleteMany({where:{id:{in:[tenantId,foreign]}}});}
    finally {await db.$disconnect();}
  });
  assert.deepEqual(await db.$queryRaw`SELECT conname::text AS name FROM pg_constraint
    WHERE conrelid='"TenantFeatureFlag"'::regclass AND contype='c' AND convalidated`,
    [{name:"TenantFeatureFlag_key_check"}]);
  assert.equal(await db.$queryRaw`SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`.then(rows=>rows.length),26);
  for(const id of [tenantId,foreign]) await db.tenant.create({data:{id,slug:id,name:"Компания "+id}});
  const passwordHash=await argon2.hash(password);
  const actor=async(role,id=tenantId,email=address())=>{
    const user=await db.user.create({data:{tenantId:id,email,roles:[role],displayName:role,passwordHash,status:"ACTIVE"}});
    const {data}=await api("/auth/login",null,{organizationSlug:id,email,password});
    return {...user,token:data.tokens.accessToken};
  };
  const owner=await actor("OWNER"), manager=await actor("EMPLOYEE"), employee=await actor("EMPLOYEE");
  const email=address(), other=await actor("CUSTOMER",foreign,email), wrong=await actor("CUSTOMER");
  const create=(token,options={},status=201)=>api("/chats",token,{title:"Клиент 雪 "+uuid(),type:"CLIENT",clientNonce:uuid(),...options},status);
  const issue=async(chatId,email,token=manager.token,status=201)=>(await api(invite,token,{email,chatId},status)).data.invitation;
  const patch=(enabled,token=owner.token,status=200)=>api("/admin/feature-flags/"+key,token,{enabled},status,"PATCH");
  const flags=async()=> (await api("/feature-flags",manager.token)).data.external_guests;
  const nonce={clientNonce:uuid(),title:"Проект №1 ✨",memberIds:[employee.id]};
  const a=(await create(manager.token,nonce)).data.chat;
  const b=(await create(manager.token)).data.chat;
  const internal=(await create(manager.token,{type:"GROUP"})).data.chat;
  await t.test("creation, nonce, role, owner, outbox, admission and membership guards",async()=>{
    assert.deepEqual([a.type,a.scope],["CLIENT","EXTERNAL"]);
    assert.equal((await create(manager.token,nonce,200)).data.chat.id,a.id);
    await create(manager.token,{...nonce,type:"GROUP"},409);
    assert.equal(await audit("chat.create",a.id),1);
    assert.equal(await db.outboxEvent.count({where:{tenantId,aggregateId:a.id}}),1);
    assert.equal(a.participants.find(p=>p.userId===manager.id&&p.canPost).role,"OWNER");
    for(const options of [{scope:"INTERNAL"},{memberIds:[other.id]},...["CLIENT","DIRECT","GROUP"].map(type=>({type,memberIds:[wrong.id]}))])
      await create(manager.token,options,400);
    await api(chat(a.id),null,undefined,401);
    await api(chat(a.id),owner.token,undefined,403);
    await issue(a.id,email,owner.token,403);
    await issue(a.id,email,employee.token,403);
    await issue(undefined,email,manager.token,403);
    await issue(a.id,employee.email,manager.token,409);
    await issue(internal.id,wrong.email,owner.token,409);
    await api(invite,manager.token,{chatId:a.id,email,role:"CUSTOMER"},400);
    const members=chat(a.id)+"/members";
    await api(members,manager.token,{userId:wrong.id},404);
    await api(members,employee.token,{userId:owner.id},403);
    await api(members,manager.token,{userId:owner.id},201);
    await api(members+"/"+employee.id,owner.token,undefined,200,"DELETE");
    await api(chat(a.id),employee.token,undefined,403);
  });
  let first,guest,userId,file;
  await t.test("parallel reissue, hash-only, native role and tenant-scoped listing",async()=>{
    assert.equal(await flags(),true);
    const rows=await Promise.all([issue(a.id,email),issue(a.id,email.toUpperCase())]);
    const pending=await db.invitation.findMany({where:{tenantId,email,status:"PENDING"}});
    assert.equal(pending.length,1);
    first=rows.find(row=>row.id===pending[0].id);
    assert.equal(first.role,"CUSTOMER");
    assert.equal(pending[0].tokenHash,createHash("sha256").update("dchat-invite-v1:"+secret(first)).digest("hex"));
    const list=(await api(invite,owner.token)).data.items;
    assert.equal(list.length,2);
    assert.ok(list.every(row=>row.role==="CUSTOMER"&&!row.inviteUrl));
    assert.equal(await audit("invitation.issue",first.id),1);
    await redeem(local(rows.find(r=>r!==first)),409);
    await redeem({...local(first),clientNonce:"x"},400);
    for(const token of [other.token,wrong.token,manager.token])
      await redeem({mode:"existing",token:secret(first),clientNonce:uuid()},409,token);
  });
  await t.test("flag no-op, concurrent disable, independent updates, transactional accept gate",async()=>{
    await patch(false,manager.token,403);
    await patch(true);
    assert.equal(await audit("admin.feature_flag.update",key),0);
    await Promise.all([patch(false),patch(false),api("/admin/feature-flags/video_messages",owner.token,{enabled:false},200,"PATCH")]);
    assert.equal(await audit("admin.feature_flag.update",key),1);
    assert.equal(await flags(),false);
    assert.equal((await api("/feature-flags",other.token)).data.external_guests,true);
    await issue(b.id,email,manager.token,403);
    await redeem(local(first),403);
    assert.equal(await db.user.count({where:{email,tenantId}}),0);
    await patch(true);
  });
  await t.test("one token produces exactly one customer, session, membership and audit",async()=>{
    const input=local(first);
    const results=await Promise.all([redeem(input,[201,409]),redeem(input,[201,409])]);
    assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
    const data=results.find(r=>r.status===201).data;
    assert.equal(data.invitation.role,"CUSTOMER");
    guest=data.tokens.accessToken;
    userId=data.user.id;
    assert.deepEqual(data.user.roles,["CUSTOMER"]);
    await redeem({...input,displayName:"Изменено"},409);
    await redeem(local(first),409);
    assert.equal(await db.user.count({where:{tenantId,email}}),1);
    assert.equal(await db.refreshToken.count({where:{tenantId,userId}}),1);
    assert.equal(await db.chatMember.count({where:{tenantId,userId,chatId:a.id,role:"GUEST",canPost:true}}),1);
    assert.equal(await audit("invitation.accept",first.id),1);
    assert.ok(!JSON.stringify(await db.auditLog.findMany({where:{tenantId}})).includes(secret(first)));
  });
  await t.test("forged internal membership cannot open chats, pin, search or manage",async()=>{
    await db.chatMember.create({data:{tenantId,userId,chatId:internal.id,role:"GUEST"}});
    assert.deepEqual((await api("/chats",guest)).data.map(c=>c.id),[a.id]);
    assert.deepEqual((await api("/chats/page",guest)).data.items.map(c=>c.id),[a.id]);
    for(const path of [chat(internal.id),chat(internal.id)+"/messages",chat(b.id),invite,"/contacts","/users/search?q=test",
      "/admin/chats","/admin/overview","/admin/feature-flags","/admin/reports","/admin/users","/admin/audit",
      "/conversations/"+internal.id+"/media/access"]) await api(path,guest,undefined,403);
    await api("/conversations/"+internal.id+"/notification-preferences",guest,undefined,404);
    await denied(internal.id,guest);
    await db.conversationNotificationPreference.create({data:{
      tenantId,userId,chatId:internal.id,mode:"muted",callNotifications:false,
    }});
    await denied(internal.id,guest);
    await api("/pinned-conversations",guest,{conversationIds:[internal.id]},404,"PUT");
    await api(chat(a.id),other.token,undefined,403);
    await api(chat(a.id),guest,undefined,403,"DELETE");
    await api(chat(a.id)+"/members",guest,{userId:employee.id},403);
    await api("/admin/users/"+userId,owner.token,{roles:["OWNER"]},403,"PATCH");
    await issue(a.id,address(),guest,403);
    for(const type of ["GROUP","CLIENT"]) await create(guest,{type},403);
    await db.chatMember.deleteMany({where:{tenantId,userId,chatId:internal.id}});
    await db.user.update({where:{id:userId},data:{roles:["CUSTOMER","OWNER"]}});
    try {
      await denied(a.id,guest,401);
      for(const path of [chat(a.id),"/admin/users","/contacts"]) await api(path,guest,undefined,401);
    } finally {await db.user.update({where:{id:userId},data:{roles:["CUSTOMER"]}});}
    const mixed=address();
    await db.user.createMany({data:[mixed,mixed.toUpperCase()].map(value=>({
      tenantId,email:value,roles:["CUSTOMER"],status:"ACTIVE",displayName:"Дубликат",
    }))});
    await issue(a.id,mixed,manager.token,409);
  });
  await t.test("guest preferences require the right tenant, user, role and CLIENT scope",async()=>{
    await denied(a.id,other.token);
    await denied(a.id,wrong.token);
    const key={tenantId,userId,chatId:a.id};
    const where={tenantId_chatId_userId:key};
    await db.chatMember.update({where,data:{role:"MEMBER"}});
    try {await denied(a.id,guest);}
    finally {await db.chatMember.update({where,data:{role:"GUEST"}});}
  });

  await t.test("guest PATCH persists partial changes with one audit each and resets to defaults",async()=>{
    const path=preferences(a.id);
    const where={tenantId,chatId:a.id,userId};
    const defaults={preferences:{conversationId:a.id,mode:"all",callNotifications:true,mutedUntil:null,updatedAt:null}};
    assert.deepEqual((await api(path,guest)).data,defaults);
    const resourceId=a.id+":"+userId;
    const expected={mode:"all",callNotifications:true,mutedUntil:null};
    for(const body of [{mode:"muted",mutedUntil:new Date(Date.now()+3600000).toISOString()},{callNotifications:false}]){
      const before=await db.auditLog.findMany({where:{tenantId},select:{id:true}});
      const {data}=await api(path,guest,body,200,"PATCH");
      Object.assign(expected,body);
      const row=await db.conversationNotificationPreference.findFirstOrThrow({where});
      assert.deepEqual(row,{...where,...expected,mutedUntil:new Date(expected.mutedUntil),updatedAt:row.updatedAt});
      assert.deepEqual(data,{preferences:{conversationId:a.id,...expected,updatedAt:row.updatedAt.toISOString()}});
      assert.deepEqual((await api(path,guest)).data,data);
      const logs=await db.auditLog.findMany({where:{tenantId,id:{notIn:before.map(r=>r.id)}}});
      assert.equal(logs.length,1);
      const [log]=logs;
      assert.equal(log.action,"notification.conversation_preferences.updated");
      assert.equal(log.actorId,userId);
      assert.equal(log.resourceType,"conversation_notification_preferences");
      assert.equal(log.resourceId,resourceId);
      assert.deepEqual(log.metadata.changedFields,Object.keys(body));
      assert.ok(log.metadata.correlationId);
    }
    assert.deepEqual((await api(path,guest,undefined,200,"DELETE")).data,defaults);
    assert.equal(await db.conversationNotificationPreference.count({where}),0);
    assert.equal(await audit("notification.conversation_preferences.reset",resourceId),1);
    assert.deepEqual((await api(path,guest)).data,defaults);
  });

  await t.test("PATCH blocked by a concurrent membership deletion cannot write after commit",async()=>{
    const key={tenantId,userId:wrong.id,chatId:a.id};
    await db.chatMember.create({data:{...key,role:"GUEST"}});
    await waitForFixtureDelivery();
    let pending;
    const before=await db.$transaction(async tx=>{
      await tx.chatMember.delete({where:{tenantId_chatId_userId:key}});
      const snapshot=await state(tx);
      pending=api(preferences(a.id),wrong.token,{mode:"muted"},[200,404],"PATCH");
      // Confirm a real lock wait before committing, without relying on fixed delays.
      for(let i=0;i<100;i++){
        const [row]=await tx.$queryRaw`SELECT EXISTS (
          SELECT FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
        ) AS waiting`;
        if(row.waiting) return snapshot;
        await new Promise(resolve=>setTimeout(resolve,20));
      }
      assert.fail("PATCH did not wait for membership deletion");
    });
    const result=await pending;
    assert.equal(result.status,404);
    assert.equal(result.data.code,"CONVERSATION_NOT_FOUND");
    assert.deepEqual(await state(),before);
  });

  const sessions=()=>db.refreshToken.count({where:{tenantId,userId,revokedAt:null}});
  await t.test("existing account, same normalized email and immutable credentials",async()=>{
    const row=await issue(b.id,email.toUpperCase());
    const account=()=>db.user.findUniqueOrThrow({where:{id:userId},
      select:{passwordHash:true,displayName:true,roles:true,tokenVersion:true,email:true,bio:true}});
    const before=await account();
    await redeem(local(row),409);
    const input={token:secret(row),mode:"existing",clientNonce:uuid()};
    await redeem(input,401);
    const results=await Promise.all([redeem(input,[200,409],guest),redeem({...input,clientNonce:uuid()},[200,409],guest)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    assert.deepEqual(await account(),before);
    assert.equal(await sessions(),2);
    assert.equal(await db.chatMember.count({where:{tenantId,userId,role:"GUEST"}}),2);
    assert.equal(await audit("invitation.accept",row.id),1);
  });
  await t.test("disable preserves existing access, read, reply, reaction, file and forwarding boundary",async()=>{
    await patch(false);
    assert.equal(await sessions(),2);
    const msg=(await send(guest,a.id)).data;
    const history=await api(chat(a.id)+"/messages",guest);
    assert.equal(history.data.items[0].text,msg.text);
    await api(chat(a.id)+"/read",guest,{messageId:msg.id},204);
    await send(guest,a.id,{replyToMessageId:msg.id});
    const react=expected=>api("/conversations/"+a.id+"/messages/"+msg.id+"/reactions",guest,{clientNonce:uuid(),emoji:"👍"},expected);
    await react(201);
    const bytes=uuid();
    const upload=async()=>{
      const form=new FormData();
      form.set("purpose","attachment");
      form.set("file",new Blob([bytes],{type:"text/plain"}),"Клиент.txt");
      return fetch(base+"/conversations/"+a.id+"/media",{method:"POST",headers:{authorization:"Bearer "+guest},body:form});
    };
    const res=await upload();
    file=await waitScan(res,base,guest);
    assert.equal((await fetch(base+"/media/"+file+"/scan-status",{headers:{authorization:"Bearer "+manager.token}})).status,404);
    assert.equal(await (await fetch(base+"/media/"+file,{headers:{authorization:"Bearer "+guest}})).text(),bytes);
    const attached=(await send(guest,a.id,{kind:"FILE",mediaId:file})).data;
    for(const [id,token] of [[b.id,guest],[internal.id,manager.token]]){
      await send(token,id,{forwardedFromMessageId:msg.id},403);
      await send(token,id,{forwardedFromMessageId:attached.id,copyMedia:true},403);
    }
    const source=(await send(manager.token,internal.id)).data;
    await send(manager.token,a.id,{forwardedFromMessageId:source.id},403);
    const set=canPost=>db.chatMember.updateMany({where:{tenantId,userId,chatId:a.id},data:{canPost}});
    await set(false);
    await send(guest,a.id,{},403);
    await react(403);
    assert.equal((await upload()).status,403);
    await set(true);
    await patch(true);
  });
  await t.test("revocation, expiry and accept race preserve invitation invariants",async()=>{
    const expired=await issue(b.id,address());
    await db.invitation.update({where:{id:expired.id},data:{expiresAt:new Date(0)}});
    await redeem(local(expired),410);
    const row=await issue(a.id,address());
    const [revoke,accept]=await Promise.all([api(invite+"/"+row.id,owner.token,undefined,[200,409],"DELETE"),
      redeem(local(row),[201,409])]);
    const won=accept.status===201;
    assert.equal(revoke.status,won?409:200);
    assert.equal(await db.user.count({where:{tenantId,email:row.email}}),Number(won));
    assert.equal(await audit("invitation.accept",row.id),Number(won));
    assert.equal(await audit("invitation.revoke",row.id),Number(!won));
    await redeem(local(row),409);
  });
  await t.test("concurrent disable and redemption serialize without partial session or grant",async()=>{
    const row=await issue(a.id,address());
    const [,result]=await Promise.all([patch(false),redeem(local(row),[201,403])]);
    const won=Number(result.status===201);
    assert.equal(await flags(),false);
    assert.equal(await audit("invitation.accept",row.id),won);
    assert.equal(await db.user.count({where:{tenantId,email:row.email}}),won);
    for(const table of [db.chatMember,db.refreshToken]) {
      assert.equal(await table.count({where:{tenantId,user:{email:row.email}}}),won);
    }
    await patch(true);
  });
  await t.test("inactive account, tenant suspension, scoped parallel removal and surviving session",async()=>{
    for(const [model,id,status] of [[db.user,userId,"REVOKED"],[db.tenant,tenantId,"SUSPENDED"]]){
      await model.update({where:{id},data:{status}});
      try {await api(chat(a.id),guest,undefined,401);await denied(a.id,guest,401);}
      finally {await model.update({where:{id},data:{status:"ACTIVE"}});}
    }
    const remove=()=>api(chat(a.id)+"/members/"+userId,manager.token,undefined,[200,404],"DELETE");
    assert.deepEqual((await Promise.all([remove(),remove()])).map(r=>r.status).sort(),[200,404]);
    assert.equal(await audit("chat.member.remove",a.id+":"+userId),1);
    await api(chat(a.id),guest,undefined,403);
    await denied(a.id,guest);
    await api("/media/"+file,guest,undefined,403);
    await send(guest,a.id,{},403);
    await send(guest,b.id);
    assert.equal(await sessions(),2);
    assert.deepEqual((await api("/chats",guest)).data.map(c=>c.id),[b.id]);
  });
});
