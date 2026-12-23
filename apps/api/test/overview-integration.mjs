import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import test from "node:test";
import { ConfigService } from "@nestjs/config";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";
import { readOverview } from "../dist/admin-overview.controller.js";

assert.equal(process.env.DCHAT_AUTH_SECRET,"integration-only-secret-for-disposable-services");
const db = new PrismaClient();
const base = process.env.DCHAT_TEST_API_BASE_URL ?? "http://127.0.0.1:3001/api/v1";
const password = randomUUID();
const tenantId = randomUUID(), other = randomUUID();

async function get(token, status=200, query="") {
  const res = await fetch(base+"/admin/overview"+query,{
    headers:token ? {authorization:"Bearer "+token} : {},
  });
  assert.equal(res.status,status);
  assert.match(res.headers.get("cache-control")??"",/no-store/);
  const json = await res.json();
  assert.doesNotMatch(JSON.stringify(json),/secret|@example|metadata|actorEmail|accessToken|refreshToken|tokenVersion|"token"|Bearer |eyJ[\w-]+\.|password|Prisma|stack|DCHAT_|https?:/i);
  if(token) assert.ok(!JSON.stringify(json).includes(token));
  if(status!==200) return assert.ok(!("overview" in json));
  assert.deepEqual(Object.keys(json),["overview"]);
  const {generatedAt,...view} = json.overview;
  assert.equal(new Date(generatedAt).toISOString(),generatedAt);
  assert.deepEqual(Object.keys(view).sort(),["counts","featureFlags","recentAudit"]);
  return view;
}

async function snapshot() {
  const models = ["user","invitation","messageReport","message","chat","auditLog","refreshToken",
    "tenantFeatureFlag","outboxEvent","authRequest"];
  const hash = createHash("sha256");
  for(const name of models){
    const rows = await db[name].findMany({where:{tenantId:{in:[tenantId,other]}}});
    hash.update(JSON.stringify(rows.map(row=>JSON.stringify(row)).sort()));
  }
  return hash.digest("hex");
}

test("overview on disposable tenants",async t=>{
  t.after(async()=>{
    try { await db.tenant.deleteMany({where:{id:{in:[tenantId,other]}}}); }
    finally { await db.$disconnect(); }
  });
  const passwordHash = await argon2.hash(password);
  const actor = async(role,id=tenantId)=>{
    const email = randomUUID()+"@example.test";
    const user = await db.user.create({data:{tenantId:id,email,roles:[role],displayName:role,passwordHash,status:"ACTIVE"}});
    const response = await fetch(base+"/auth/login",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({organizationSlug:id,email,password})});
    assert.equal(response.status,200);
    return {user,token:(await response.json()).tokens.accessToken};
  };
  for(const id of [tenantId,other]) await db.tenant.create({data:{id,slug:id,name:"Test "+id}});
  const owner=await actor("OWNER"), outside=await actor("OWNER",other);
  const empty={usersActive:1,usersInvited:0,usersSuspended:0,usersRevoked:0,chatsTotal:0,
    invitesPending:0,reportsOpen:0,messages24h:0};
  await t.test("empty except for owner, defaults and runtime restrictions",async()=>{
    const result=await get(owner.token);
    assert.deepEqual(result.counts,empty);
    assert.deepEqual(result.featureFlags.map(f=>[f.key,f.enabled,f.effectiveEnabled]),[
      ["voice_messages",true,false],["video_messages",true,false],["message_forwarding",true,true],["external_guests",true,true],
    ]);
    const blank = randomUUID();
    await db.tenant.create({data:{id:blank,slug:blank,name:"Empty"}});
    try {
      const row = await readOverview(db,new ConfigService(),blank,new Date());
      assert.deepEqual(row.counts,{...empty,usersActive:0});
      assert.deepEqual(row.recentAudit,[]);
    } finally {await db.tenant.delete({where:{id:blank}});}
  });
  const admin=await actor("ADMIN");
  await t.test("roles, scope override and account or tenant suspension",async()=>{
    await get(null,401);
    for(const role of ["EMPLOYEE","CUSTOMER","SUPPORT","SECURITY_ADMIN"]) await get((await actor(role)).token,403);
    for(const key of ["tenantId","userId","now","limit","unknown"]) await get(admin.token,400,"?"+key+"="+other);
    for(const [model,id,status] of [[db.user,admin.user.id,"REVOKED"],[db.user,admin.user.id,"SUSPENDED"],[db.tenant,tenantId,"SUSPENDED"]]){
      await model.update({where:{id},data:{status}});
      try { await get(admin.token,401); }
      finally {await model.update({where:{id},data:{status:"ACTIVE"}});}
    }
  });

  const now=new Date(), at=ms=>new Date(+now+ms);
  for(const status of ["INVITED","SUSPENDED","REVOKED","INVITED"]) {
    await db.user.create({data:{tenantId,status,email:randomUUID()+"@example.test",displayName:status}});
  }
  for(const who of [owner,outside]){
    const id=who.user.tenantId, userId=who.user.id;
    const chat=await db.chat.create({data:{tenantId:id,createdById:userId,type:"GROUP",title:"secret"}});
    for(const [i,status] of ["open","reviewing","resolved","dismissed"].entries()){
      const message=await db.message.create({data:{tenantId:id,chatId:chat.id,senderId:userId,
        createdAt:at([-86400001,-86400000,-3000,-2000][i]),kind:i===2?"SYSTEM":"TEXT",
        deletedAt:i===3?now:null,text:"secret"}});
      await db.messageReport.create({data:{tenantId:id,id:"report_"+randomUUID(),conversationId:chat.id,
        reporterId:userId,messageId:message.id,reason:"spam",status}});
    }
    for(const [status,offset] of [["PENDING",600000],["PENDING",0],["PENDING",-1],["REVOKED",600000],["ACCEPTED",600000]]){
      await db.invitation.create({data:{tenantId:id,status,invitedById:userId,email:randomUUID()+"@example.test",
        tokenHash:randomBytes(32).toString("hex"),expiresAt:at(offset)}});
    }
    await db.tenantFeatureFlag.create({data:{tenantId:id,key:"message_forwarding",enabled:id===other,updatedBy:userId}});
  }
  await db.chat.create({data:{tenantId,type:"CHANNEL",createdById:owner.user.id,title:"secret"}});
  const events=[];
  for(let i=0;i<9;i++){
    const event=await db.auditLog.create({data:{tenantId,actorId:owner.user.id,action:"action."+i,
      resourceType:"test",metadata:{secret:true},occurredAt:at(60000+Math.floor(i/2))}});
    events.push({id:event.id,action:event.action,actorName:"OWNER",occurredAt:event.occurredAt.toISOString()});
  }
  await db.auditLog.create({data:{tenantId:other,action:"foreign",resourceType:"test",occurredAt:at(90000)}});
  await t.test("exact 24h and expiry boundaries on PostgreSQL",async()=>{
    const atTime = time=>readOverview(db,new ConfigService(),tenantId,time);
    const exact=await atTime(now);
    assert.equal(exact.counts.messages24h,3);
    assert.equal(exact.counts.invitesPending,1);
    assert.equal((await atTime(at(-1))).counts.invitesPending,2);
    assert.equal((await atTime(at(1))).counts.messages24h,2);
  });
  await t.test("isolated projections, stable audit order and parallel reads without writes",async()=>{
    const before=await snapshot();
    const view=await get(owner.token);
    assert.deepEqual(view.counts,{...empty,usersActive:6,usersInvited:2,usersSuspended:1,usersRevoked:1,
      chatsTotal:2,invitesPending:1,reportsOpen:2,messages24h:2});
    const expected=events.sort((a,b)=>b.occurredAt.localeCompare(a.occurredAt)||b.id.localeCompare(a.id)).slice(0,6);
    assert.deepEqual(view.recentAudit,expected);
    assert.equal(view.featureFlags[2].enabled,false);
    const foreign=await get(outside.token);
    assert.deepEqual(foreign.counts,{...empty,chatsTotal:1,invitesPending:1,reportsOpen:2,messages24h:2});
    assert.equal(foreign.featureFlags[2].enabled,true);
    assert.equal(foreign.recentAudit[0].action,"foreign");
    assert.ok(!foreign.recentAudit.some(e=>e.action.startsWith("action.")));
    for(const row of await Promise.all([get(admin.token),get(owner.token),get(admin.token)])) assert.deepEqual(row,view);
    assert.equal(await snapshot(),before);
  });
});
