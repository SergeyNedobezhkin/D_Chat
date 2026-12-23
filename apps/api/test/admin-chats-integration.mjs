import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import test from "node:test";
import { request } from "node:http";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";
import { AdminChatsController } from "../dist/admin-chats.controller.js";
import { encodeCursor } from "../dist/modules/chat/chat-cursor.js";

assert.equal(process.env.DCHAT_AUTH_SECRET,"integration-only-secret-for-disposable-services");
const db = new PrismaClient({log:[{emit:"event",level:"query"}]});
const statements=[];
db.$on("query",event=>statements.push(event.query));
const base = process.env.DCHAT_TEST_API_BASE_URL ?? "http://127.0.0.1:3001/api/v1";
const password = randomUUID();
const tenantId = randomUUID(), other = randomUUID();

async function get(token, status=200, query="") {
  const res = await fetch(base+"/admin/chats"+query,{
    headers:token ? {authorization:"Bearer "+token} : {},
  });
  assert.equal(res.status,status);
  assert.match(res.headers.get("cache-control")??"",/no-store/);
  const json = await res.json();
  assert.doesNotMatch(JSON.stringify(json),/secret|@example|metadata|actorEmail|accessToken|refreshToken|tokenVersion|"token"|Bearer |eyJ[\w-]+\.|password|Prisma|stack|DCHAT_|https?:/i);
  if(token) assert.ok(!JSON.stringify(json).includes(token));
  if(status!==200) return assert.ok(!("chats" in json));
  assert.deepEqual(Object.keys(json).sort(),["chats","cursor"]);
  for(const item of json.chats){
    assert.deepEqual(Object.keys(item).sort(),["createdAt","id","lastMessageAt","memberCount","messageCount","scope","title","type","updatedAt"]);
    for(const n of [item.memberCount,item.messageCount]) assert.ok(Number.isSafeInteger(n)&&n>=0);
  }
  return json;
}

async function snapshot() {
  const models = ["chatMember","user","invitation","messageReport","message","chat","auditLog","refreshToken",
    "tenantFeatureFlag","outboxEvent","authRequest"];
  const hash = createHash("sha256");
  for(const name of models){
    const rows = await db[name].findMany({where:{tenantId:{in:[tenantId,other]}}});
    hash.update(JSON.stringify(rows.map(row=>JSON.stringify(row)).sort()));
  }
  return hash.digest("hex");
}

test("admin chats on disposable tenants",async t=>{
  t.after(async()=>{
    try { await db.tenant.deleteMany({where:{id:{in:[tenantId,other]}}}); }
    finally { await db.$disconnect(); }
  });
  const passwordHash = await argon2.hash(password);
  let client = 0;
  const actor = async(role,id=tenantId)=>{
    const email = randomUUID()+"@example.test";
    const user = await db.user.create({data:{tenantId:id,email,roles:[role],displayName:role,passwordHash,status:"ACTIVE"}});
    const response = await fetch(base+"/auth/login",{method:"POST",headers:{"content-type":"application/json","x-forwarded-for":"192.0.2."+(++client)},
      body:JSON.stringify({organizationSlug:id,email,password})});
    assert.equal(response.status,200);
    return {user,token:(await response.json()).tokens.accessToken};
  };
  for(const id of [tenantId,other]) await db.tenant.create({data:{id,slug:id,name:"Test "+id}});
  const owner=await actor("OWNER"), outside=await actor("OWNER",other);
  assert.deepEqual(await get(owner.token),{chats:[],cursor:null});
  const admin=await actor("ADMIN");
  const member=await actor("EMPLOYEE"), second=await actor("SUPPORT");
  await t.test("roles, scope override and account or tenant suspension",async()=>{
    await get(null,401);
    for(const who of [member,second]) await get(who.token,403);
    for(const role of ["CUSTOMER","SECURITY_ADMIN"]) await get((await actor(role)).token,403);
    for(const key of ["tenantId","userId","now","limit","unknown","order","offset","status","kind","roomType","securityLevel","chatId"]) await get(admin.token,400,"?"+key+"="+other);
    for(const [model,id,status] of [[db.user,admin.user.id,"REVOKED"],[db.user,admin.user.id,"SUSPENDED"],[db.tenant,tenantId,"SUSPENDED"]]){
      await model.update({where:{id},data:{status}});
      try { await get(admin.token,401); }
      finally {await model.update({where:{id},data:{status:"ACTIVE"}});}
    }
  });


  await t.test("invalid input, foreign cursor kinds, content-length and chunked GET",async()=>{
    for(const query of ["q=a&q=b","type=GROUP&type=GROUP","scope=internal","type=foo","cursor=","cursor=bad",
      "cursor="+encodeCursor("admin-chat",new Date(),[randomUUID()]),
      "limit=0","limit=101","limit=1.5","limit=","q="+"y".repeat(101),
      ...["chat","audit","report","user","message"].map(k=>"cursor="+encodeCursor(k,new Date(),randomUUID()))]){
      await get(owner.token,400,"?"+query);
    }
    for(const headers of [{"content-length":"2"},{"transfer-encoding":"chunked"}]){
      const result=await new Promise((resolve,reject)=>{
        const req=request(base+"/admin/chats",{method:"GET",headers:{...headers,authorization:"Bearer "+owner.token}},res=>{
          res.resume();
          res.on("end",()=>resolve(res));
        });
        req.on("error",reject);
        req.end("{}");
      });
      assert.equal(result.statusCode,400);
      assert.match(result.headers["cache-control"],/no-store/);
    }
  });

  const now=new Date(), ids=[];
  const data=[
    ["DIRECT","INTERNAL",null],["GROUP","INTERNAL","Команда %_"],["CHANNEL","INTERNAL","Команда X"],
    ["CLIENT","EXTERNAL","КОМАНДА %Y"],["GROUP","INTERNAL","Café_"],["GROUP","INTERNAL","Back\\slash"],
  ];
  for(const [type,scope,title] of data){
    const row=await db.chat.create({data:{tenantId,type,scope,title,createdAt:now,createdById:member.user.id,
      avatarUrl:"secret",crmExternalId:"secret-crm"}});
    ids.push(row.id);
  }
  const older=await db.chat.create({data:{tenantId,createdById:member.user.id,type:"GROUP",createdAt:new Date(+now-1)}});
  const foreign=await db.chat.create({data:{tenantId:other,createdById:outside.user.id,type:"GROUP",title:"Outside"}});
  await db.chatMember.createMany({data:[member,second].map(({user})=>({tenantId,chatId:ids[1],userId:user.id}))});
  await db.chatMember.create({data:{tenantId:other,chatId:foreign.id,userId:outside.user.id}});
  await db.message.create({data:{tenantId:other,chatId:foreign.id,text:"secret"}});
  for(const [index,kind] of ["TEXT","SYSTEM","TEXT"].entries()){
    await db.message.create({data:{tenantId,kind,chatId:ids[1],senderId:member.user.id,
      text:"secret-message",metadata:{secret:true},createdAt:new Date(+now+index),
      deletedAt:index===2?new Date(+now+500):null,editedAt:index===0?new Date(+now+300):null}});
  }
  await db.chat.update({where:{id:ids[1]},data:{updatedAt:new Date(+now+900)}});
  const before=await snapshot();
  const full=await get(owner.token);
  await t.test("non-member projection, native enums, exact tenant counts and MAX(createdAt)",async()=>{
    assert.equal(full.cursor,null);
    assert.deepEqual(full.chats.map(row=>row.id),[...ids.slice().sort().reverse(),older.id]);
    assert.deepEqual(await get(admin.token),full);
    for(const [i,id] of ids.entries()){
      const chat=full.chats.find(row=>row.id===id);
      assert.deepEqual([chat.type,chat.scope,chat.title],data[i]);
      assert.equal(chat.createdAt,now.toISOString());
      assert.equal(chat.updatedAt,new Date(chat.updatedAt).toISOString());
      assert.equal(chat.memberCount,i===1?2:0);
      assert.equal(chat.messageCount,i===1?3:0);
      assert.equal(chat.lastMessageAt,i===1?new Date(+now+2).toISOString():null);
    }
    assert.equal(await db.chatMember.count({where:{tenantId,userId:owner.user.id}}),0);
    const result=await get(outside.token);
    assert.deepEqual(result.chats.map(c=>[c.id,c.memberCount,c.messageCount]),[[foreign.id,1,1]]);

  });
  await t.test("trim, case-insensitive Unicode and literal wildcard search by title only",async()=>{
    const search=async(query,extra="")=>(await get(admin.token,200,"?q="+encodeURIComponent(query)+extra)).chats.map(c=>c.id).sort();
    assert.deepEqual(await search("  оМаН  "),ids.slice(1,4).sort());
    assert.deepEqual(await search("%"),[ids[1],ids[3]].sort());
    assert.deepEqual(await search("_"),[ids[1],ids[4]].sort());
    assert.deepEqual(await search("\\"),[ids[5]]);
    assert.deepEqual(await search("команда","&type=CLIENT&scope=EXTERNAL"),[ids[3]]);
    assert.deepEqual(await search("команда","&type=CLIENT&scope=INTERNAL"),[]);
    for(const q of ["secret",member.user.email,"x".repeat(100)]) assert.deepEqual(await search(q),[]);
    assert.deepEqual(await get(owner.token,200,"?q=+&limit=100"),full);
  });
  await t.test("keyset across tied timestamps and filtered pages",async()=>{
    for(const suffix of ["","&type=GROUP"]){
      const seen=[];
      let cursor=null;
      do {
        const page=await get(admin.token,200,"?limit=2"+suffix+(cursor?"&cursor="+cursor:""));
        assert.ok(page.chats.length>0&&page.chats.length<=2);
        seen.push(...page.chats);
        assert.ok(seen.length<=full.chats.length);
        cursor=page.cursor;
      } while(cursor);
      assert.equal(cursor,null);
      assert.deepEqual(seen,full.chats.filter(c=>!suffix||c.type==="GROUP"));
    }
  });
  await t.test("three bounded statements and parallel GET without writes",async()=>{
    const controller=new AdminChatsController(db);
    for(const limit of [1,100]){
      statements.length=0;
      await controller.get({tenantId},{headers:{},url:"/admin/chats?limit="+limit});
      assert.equal(statements.length,3);
      for(const sql of statements){
        assert.match(sql,/WHERE .*tenantId/);
        assert.doesNotMatch(sql,/"text"|"metadata"|"avatarUrl"|"senderId"|"email"/);
      }
      for(const sql of statements.slice(1)) assert.match(sql,/chatId" IN .*GROUP BY/);
    }
    for(const result of await Promise.all([get(owner.token),get(admin.token),get(owner.token)])) assert.deepEqual(result,full);
    assert.equal(await snapshot(),before);
  });
});
