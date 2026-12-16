import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";
import { googleFixture } from "./google-fixture.mjs";
import { githubFixture } from "./github-fixture.mjs";

const base = process.env.DCHAT_TEST_API_BASE_URL ?? "http://127.0.0.1:3001/api/v1";
const secret = process.env.DCHAT_AUTH_SECRET;
assert.equal(secret, "integration-only-secret-for-disposable-services");
const db = new PrismaClient();
const tenantId = randomUUID(), foreign = randomUUID();
const password = randomUUID();
const passwordHash = await argon2.hash(password);
const address = () => randomUUID()+"@example.test";
const hash = () => createHash("sha256").update(randomUUID()).digest("hex");
const approve = {approve:"oauth"};
const actor = (role, tenant = tenantId) => db.user.create({data:{
  tenantId:tenant,email:address(),displayName:"Проверка "+role,status:"ACTIVE",roles:[role],passwordHash,
}});
const read = id => db.user.findUniqueOrThrow({where:{id}});
const lookup = email => db.user.findUniqueOrThrow({where:{tenantId_email:{tenantId,email}}});
const identities = userId => db.authIdentity.findMany({where:{tenantId,userId},orderBy:{provider:"asc"}});
const sessions = userId => db.refreshToken.findMany({where:{tenantId,userId,revokedAt:null}});
const approvals = resourceId => db.auditLog.findMany({where:{tenantId,resourceId,action:"admin.user.oauth_approved"}});
let client = 10;
async function request(path, token, body, extra={}) {
  const res = await fetch(base+path,{
    method:!body?"GET":path.startsWith("/admin/")?"PATCH":"POST",
    headers:{"content-type":"application/json","x-forwarded-for":"198.18.11."+client++,
      ...(token?{authorization:"Bearer "+token}:{}),...extra},
    body:body && JSON.stringify(body),
  });
  assert.ok(res.status<500,"unexpected server error "+path.split("?")[0]);
  const data = await res.json();
  if (path.startsWith("/admin/")) {
    assert.ok(!res.headers.has("set-cookie"));
    const serialized = JSON.stringify(data);
    assert.ok(!serialized.includes(tenantId) && !serialized.includes(foreign));
    assert.doesNotMatch(serialized,/subject|passwordHash|tokenVersion|accessToken|refreshToken|"tenantId":|challenge|authorization|Prisma/i);
  }
  return {status:res.status,data};
}
async function login(account) {
  const res = await request("/auth/login",null,{organizationSlug:account.tenantId,email:account.email,password});
  assert.equal(res.status,200);
  return res.data.tokens.accessToken;
}
const patch = (id,token,body=approve) => request("/admin/users/"+id,token,body);
const queue = (token,query="") => request("/admin/users?approval=pending"+query,token);
async function oauth(provider, op, payload) {
  const callback = "http://localhost:13300/api/nest/auth/oauth/"+provider+"/callback";
  const body = {callback,...payload};
  const proof = createHmac("sha256",secret).update(provider+":"+op+":"+JSON.stringify(body)).digest("hex");
  return request("/auth/oauth/"+provider+"/"+op,null,body,{"x-dchat-proof":proof});
}
function person(provider) {
  const sub = provider==="github" ? BigInt("0x"+randomUUID().replaceAll("-","")).toString() : randomUUID();
  return {sub,email:address(),name:"Тест 🌍",email_verified:true};
}
async function prepare(provider, profile, undotted=false) {
  const start = await oauth(provider,"start",{organizationSlug:tenantId,returnTo:"/"});
  assert.equal(start.status,200);
  const {state,binding,authorization} = start.data;
  const q = new URL(authorization).searchParams;
  const challenge = q.get("code_challenge");
  if(provider==="github") assert.equal(q.get("client_id"),undotted?"Ov23li12345678901234":"Iv1.8a61f9b3a7aba766");
  const code = provider==="google" ? await googleFixture({profile,nonce:q.get("nonce"),challenge})
    : await githubFixture({profile:{id:profile.sub,name:profile.name},emails:[{email:profile.email,primary:true,verified:profile.email_verified}],challenge});
  return () => oauth(provider,"callback",{state,binding,code});
}
async function pending(provider, profile, undotted=false) {
  const result = await (await prepare(provider,profile,undotted))();
  assert.equal(result.status,200);
  assert.equal(result.data.pending,true);
  assert.ok(!result.data.tokens);
}
after(async()=>{
  try {
    await googleFixture({enabled:true,policy:"automatic"});
    await githubFixture({enabled:true,policy:"automatic",undotted:false});
    await db.tenant.deleteMany({where:{id:{in:[tenantId,foreign]}}});
  } finally {await db.$disconnect();}
});

test("approval with PostgreSQL, Redis and deterministic providers", async t=>{
  for(const id of [tenantId,foreign]) await db.tenant.create({data:{id,slug:id,name:"Approval"}});
  const owner = await actor("OWNER"), admin = await actor("ADMIN"), employee = await actor("EMPLOYEE");
  const root = await login(owner), manager = await login(admin), member = await login(employee);
  const outside = await login(await actor("OWNER",foreign));
  const tenant = status => db.tenant.update({where:{id:tenantId},data:{status}});
  async function seed(role="EMPLOYEE", provider="google", org=tenantId) {
    return db.user.create({data:{
      tenantId:org,status:"INVITED",roles:[role],email:address(),displayName:"Заявка",
      identities:{create:{provider,subject:randomUUID()}},
    }});
  }
  const first = await seed(), second = await seed("EMPLOYEE","github"), privileged = await seed("ADMIN");
  const other = await seed("EMPLOYEE","github",foreign);
  const unsupported = await seed("EMPLOYEE","other");
  const activated = await seed();
  await db.authIdentity.updateMany({where:{userId:activated.id},data:{activatedAt:new Date()}});
  const mixed = await seed();
  await db.user.update({where:{id:mixed.id},data:{passwordHash}});

  await t.test("tenant queue, keyset paging, role and case-insensitive search",async()=>{
    const seen = [];
    let cursor = "";
    do {
      const result = await queue(manager,"&role=EMPLOYEE&status=INVITED&limit=1&q="+encodeURIComponent("ЗАЯВКА")+cursor);
      assert.equal(result.status,200);
      assert.equal(result.data.users.length,1);
      const [row] = result.data.users;
      assert.deepEqual(row.oauthApproval,{eligible:true,providers:[row.id===first.id?"google":"github"]});
      assert.ok(row.createdAt && row.updatedAt && row.displayName && row.email);
      seen.push(row.id);
      assert.ok(seen.length<=2);
      cursor = result.data.cursor ? "&cursor="+encodeURIComponent(result.data.cursor) : "";
    } while(cursor);
    assert.deepEqual(seen.sort(),[first.id,second.id].sort());
    assert.deepEqual((await queue(outside)).data.users.map(u=>u.id),[other.id]);
  });
  await t.test("invalid query, UUID, command or mixed role change",async()=>{
    for(const query of ["approval=all","approval=pending&status=ACTIVE","approval=pending&approval=pending","limit=101","cursor=bad","tenantId="+foreign])
      assert.equal((await request("/admin/users?"+query,root)).status,400);
    assert.equal((await patch("wrong",root)).status,400);
    for(const data of [{approve:null},{approve:"local"},{...approve,extra:true},{...approve,roles:null}])
      assert.equal((await patch(first.id,root,data)).status,400);
    for(const data of [{...approve,roles:["OWNER"]},{...approve,status:"ACTIVE"},{status:"ACTIVE",roles:["ADMIN"]}])
      assert.equal((await patch(first.id,root,data)).status,409);
    for(const bad of [unsupported,activated,mixed]) assert.equal((await patch(bad.id,root)).status,409);
    assert.deepEqual(await read(first.id),first);
  });
  await t.test("logged out, employee, self, privilege, tenant and suspended guards",async()=>{
    for(const [token,status] of [[null,401],[member,403],[outside,404]]){
      assert.equal((await patch(first.id,token)).status,status);
      if(!token || token===member) assert.equal((await queue(token)).status,status);
    }
    assert.equal((await patch(owner.id,root)).status,409);
    assert.equal((await patch(privileged.id,manager)).status,403);
    assert.equal((await patch(owner.id,manager)).status,403);
    assert.equal((await patch(first.id,manager,{roles:["ADMIN"]})).status,403);
    assert.equal((await patch(other.id,root)).status,404);
    await tenant("SUSPENDED");
    try {assert.equal((await patch(first.id,root)).status,401);} finally {await tenant("ACTIVE");}
    await db.user.update({where:{id:admin.id},data:{status:"SUSPENDED"}});
    try {assert.equal((await patch(first.id,manager)).status,401);}
    finally {await db.user.update({where:{id:admin.id},data:{status:"ACTIVE"}});}
    assert.deepEqual(await read(first.id),first);
    assert.deepEqual(await read(other.id),other);
    assert.equal((await approvals(first.id)).length,0);
  });
  await t.test("unverified local cannot be activated directly or via suspend and can still use email code",async()=>{
    const email = address();
    const res = await request("/auth/register",null,{organizationSlug:tenantId,email,password,displayName:"Local",clientNonce:randomUUID()});
    assert.equal(res.status,202);
    const local = await lookup(email);
    const where = {userId:local.id,tenantId};
    const verification = await db.emailVerification.findFirstOrThrow({where});
    assert.equal((await queue(root,"&q="+encodeURIComponent(email))).data.users.length,0);
    assert.equal((await request("/admin/users?status=INVITED&q="+encodeURIComponent(email),root)).data.users[0].id,local.id);
    for (const data of [approve,{status:"ACTIVE"},{status:"SUSPENDED"},{status:"REVOKED"}])
      assert.equal((await patch(local.id,root,data)).status,409);
    assert.deepEqual(await read(local.id),local);
    assert.deepEqual(await db.emailVerification.findFirst({where}),verification);
    const {messages} = await (await fetch(process.env.DCHAT_TEST_MAIL_BASE_URL+"/messages")).json();
    const code = messages.find(m=>m.to.includes(email)).text.match(/Ваш код DChat: (\d{8})/)[1];
    const verified = await request("/auth/verify-email",null,{challenge:res.data.verification.challenge,code});
    assert.equal(verified.status,200);
    assert.ok(verified.data.tokens.accessToken);
    assert.equal((await sessions(local.id)).length,1);
  });

  const chat = await db.chat.create({data:{tenantId,title:"Sentinel",type:"GROUP",createdById:owner.id}});
  await db.chatMember.create({data:{tenantId,chatId:chat.id,userId:owner.id,role:"OWNER"}});
  await db.message.create({data:{tenantId,chatId:chat.id,senderId:owner.id,text:randomUUID()}});
  await db.passwordRecovery.create({data:{tenantId,userId:owner.id,secretHash:hash(),purpose:"password-reset",credential:hash(),expiresAt:new Date(Date.now()+900000)}});
  const snapshot = () => Promise.all(["chat","message","chatMember","emailVerification","passwordRecovery"].map(k=>db[k].findMany({where:{tenantId}})));
  const before = await snapshot();

  await t.test("parallel approvals revoke stale family once, generic route is guarded, restore remains separate",async()=>{
    const expiresAt = new Date(Date.now()+60000);
    await db.refreshToken.create({data:{tenantId,userId:first.id,familyId:randomUUID(),tokenHash:hash(),expiresAt,familyExpiresAt:expiresAt}});
    const responses = await Promise.all([patch(first.id,root),patch(first.id,manager)]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
    assert.equal((await patch(first.id,root)).status,409);
    assert.equal((await read(first.id)).tokenVersion,first.tokenVersion+1);
    assert.equal((await sessions(first.id)).length,0);
    assert.equal((await approvals(first.id)).length,1);
    assert.equal((await patch(second.id,manager,{status:"ACTIVE"})).status,200);
    assert.equal((await approvals(second.id)).length,1);
    for(const status of ["SUSPENDED","REVOKED"]){
      assert.equal((await patch(second.id,manager,{status})).status,200);
      assert.equal((await patch(second.id,manager)).status,409);
      assert.equal((await read(second.id)).status,status);
      assert.equal((await patch(second.id,manager,{status:"ACTIVE"})).status,200);
    }
    assert.equal((await approvals(second.id)).length,1);
  });
  for (const [provider,undotted] of [["google",false],["github",false],["github",true]]) {
    await t.test(provider+" required, policy switch, explicit approval, activation and repeat"+(undotted?" Ov23li":""),async()=>{
      const profile = person(provider);
      const fixture = provider==="google"?googleFixture:githubFixture;
      await fixture({enabled:true,policy:"required",undotted});
      await pending(provider,profile,undotted);
      await fixture({policy:"automatic"});
      await pending(provider,profile,undotted);
      const target = await lookup(profile.email);
      assert.equal(target.status,"INVITED");
      assert.equal(target.passwordHash,null);
      const [identity] = await identities(target.id);
      assert.equal(identity.activatedAt,null);
      assert.equal((await sessions(target.id)).length,0);
      assert.equal((await patch(target.id,manager)).status,200);
      const active = await read(target.id);
      assert.deepEqual(active,{...target,status:"ACTIVE",tokenVersion:target.tokenVersion+1,updatedAt:active.updatedAt});
      assert.deepEqual(await identities(target.id),[identity]);
      assert.equal((await sessions(target.id)).length,0);
      const [audit] = await approvals(target.id);
      assert.equal(audit.actorId,admin.id);
      assert.ok(audit.metadata.requestId);
      assert.deepEqual(audit.metadata.providers,[provider]);
      assert.ok(!JSON.stringify(audit).includes(identity.subject) && !JSON.stringify(audit).includes(target.email));
      let stamp;
      for(let i=1;i<=2;i++){
        const result = await (await prepare(provider,profile,undotted))();
        assert.equal(result.status,200);
        assert.equal(result.data.user.id,target.id);
        assert.equal((await request("/auth/me",result.data.tokens.accessToken)).status,200);
        const [linked] = await identities(target.id);
        assert.ok(linked.activatedAt);
        stamp ??= linked.activatedAt;
        assert.deepEqual(linked,{...identity,activatedAt:stamp});
        assert.equal((await sessions(target.id)).length,i);
      }
      assert.equal(await db.auditLog.count({where:{tenantId,actorId:target.id,action:"auth.oauth."+provider+".access_activated"}}),1);
      assert.deepEqual(await read(target.id),active);
      await fixture({undotted:false});
    });
  }
  await t.test("approval does not link a different provider or bypass verified email",async()=>{
    await googleFixture({policy:"required"});
    await githubFixture({enabled:true,undotted:false});
    const profile = person("google");
    await pending("google",profile);
    const target = await lookup(profile.email);
    const another = {...person("github"),email:profile.email};
    assert.equal((await (await prepare("github",another))()).status,403);
    assert.equal((await patch(target.id,root)).status,200);
    assert.equal((await (await prepare("github",{...another,email_verified:false}))()).status,403);
    assert.equal((await identities(target.id)).length,1);
    assert.equal((await sessions(target.id)).length,0);
    assert.equal((await (await prepare("google",profile))()).status,200);
    assert.equal((await (await prepare("github",another))()).status,200);
    const linked = await identities(target.id);
    assert.deepEqual(linked.map(i=>i.provider),["github","google"]);
    assert.ok(linked.every(i=>i.activatedAt));
    assert.equal((await approvals(target.id)).length,1);
  });
  await t.test("concurrent callback and approval produce a serial result",async()=>{
    await googleFixture({policy:"required"});
    const profile = person("google");
    await pending("google",profile);
    const target = await lookup(profile.email);
    const finish = await prepare("google",profile);
    const [approved,result] = await Promise.all([patch(target.id,root),finish()]);
    assert.equal(approved.status,200);
    assert.equal(result.status,200);
    if(result.data.pending) {
      assert.equal((await sessions(target.id)).length,0);
      assert.ok(!result.data.tokens);
      assert.equal((await (await prepare("google",profile))()).status,200);
    } else assert.ok(result.data.tokens.accessToken);
    assert.equal((await identities(target.id)).length,1);
    assert.ok((await identities(target.id))[0].activatedAt);
    assert.equal((await sessions(target.id)).length,1);
    assert.equal((await approvals(target.id)).length,1);
    assert.equal((await read(target.id)).tokenVersion,target.tokenVersion+1);
  });
  await t.test("recovery, email verification, memberships and messages unchanged",async()=>{
    assert.deepEqual(await snapshot(),before);
  });
});
