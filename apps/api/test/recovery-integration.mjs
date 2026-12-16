import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";
import { AuthService } from "../dist/auth/auth.service.js";
import { ConfigService } from "@nestjs/config";

const db = new PrismaClient();
const base = (process.env.DCHAT_TEST_API_BASE_URL ?? "http://127.0.0.1:3001/api/v1") + "/auth/";
const mail = process.env.DCHAT_TEST_MAIL_BASE_URL;
const key = process.env.DCHAT_AUTH_SECRET;
assert.equal(key, "integration-only-secret-for-disposable-services");
const origin = "http://localhost:13300";
const [tenantId, other, suspended] = [randomUUID(), randomUUID(), randomUUID()];
const oldPassword = randomUUID();
const passwordHash = await argon2.hash(oldPassword);
const address = () => randomUUID() + "@example.test";
const secret = () => randomBytes(32).toString("base64url");
const hash = value => createHash("sha256").update(value).digest("hex");
let counter = 0;
const ip = () => "192.0.2." + (++counter);
const control = body => fetch(mail + "/control", { method:"PUT", body:JSON.stringify(body) });
const inbox = async email => (await (await fetch(mail + "/messages")).json()).messages.filter(m => m.to.includes(email));
const account = (patch = {}) => db.user.create({ data:{
  tenantId, status:"ACTIVE", displayName:"Тест 🌍", email:address(), passwordHash, ...patch,
} });
const lookup = user => db.passwordRecovery.findUnique({ where:{ tenantId_userId:{ tenantId, userId:user.id } } });
const audit = user => db.auditLog.findMany({ where:{ tenantId, resourceId:user.id } });
const read = user => db.user.findUniqueOrThrow({ where:{ id:user.id } });
async function waitFor(fn) {
  for (let i=0; i<160; i++) {
    if (await fn()) return;
    await delay(50);
  }
  assert.fail("timeout waiting for capture or audit");
}
async function post(path, data, client = ip(), signed = true) {
  const body = JSON.stringify(data);
  const proof = createHmac("sha256", key).update("recovery:" + path.split("/")[1] + ":" + body).digest("hex");
  return fetch(base + path, { method:"POST", body, headers:{
    "x-forwarded-for":client, "content-type":"application/json", "x-dchat-proof":signed ? proof : "bad",
  } });
}
async function recovery(op, data, expected, client, signed) {
  const res = await post("recovery/" + op, { organizationSlug:tenantId, origin, ...data }, client, signed);
  assert.equal(res.status, expected);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.ok(!res.headers.has("set-cookie"));
  const text = await res.text();
  if (expected === 202) assert.equal(text, '{"accepted":true}');
  if (expected === 204) assert.equal(text, "");
  assert.doesNotMatch(text, /@|passwordHash|tokenVersion|redis|prisma|secret|tenantId|authorization/i);
  return text;
}
const ask = (email, organizationSlug = tenantId, status = 202, client) =>
  recovery("request", { email, organizationSlug }, status, client);
const reset = (token, password = randomUUID(), status = 400, patch = {}, client) =>
  recovery("reset", { secret: token, password, ...patch }, status, client);
async function issue(user) {
  await ask("  " + user.email.toUpperCase() + " ");
  await waitFor(async () => (await lookup(user))?.sentAt);
  const msg = (await inbox(user.email)).at(-1);
  assert.equal(msg.subject, "Восстановление пароля DChat");
  const link = new URL(msg.text.match(/http[^\s]+/)[0]);
  assert.equal(link.origin + link.pathname + link.search, origin + "/");
  assert.ok(/^#reset=[\w-]{43}$/.test(link.hash));
  const raw = link.hash.slice(7);
  const row = await lookup(user);
  assert.equal(row.secretHash, hash(raw));
  assert.equal(row.purpose, "password-reset");
  assert.ok(row.expiresAt > Date.now() && row.expiresAt - Date.now() <= 900000);
  assert.ok(!JSON.stringify(row).includes(raw));
  assert.equal(msg.idempotencyKey, "dchat-recovery-" + row.secretHash);
  return raw;
}
after(async () => {
  try {
    await control({});
    await db.tenant.deleteMany({ where:{ id:{ in:[tenantId, other, suspended] } } });
  } finally { await db.$disconnect(); }
});

test("recovery PostgreSQL, Redis and mail capture", async t => {
  for (const id of [tenantId, other, suspended]) {
    await db.tenant.create({ data:{ id, slug:id, name:"Recovery", status:id === suspended ? "SUSPENDED" : "ACTIVE" } });
  }
  const user = await account({ tokenVersion:7, roles:["OWNER"], avatarUrl:"https://example.test/a" });
  const twin = await account({ tenantId:other, email:user.email });
  const binding = { tenantId, userId:user.id };
  const expiresAt = new Date(Date.now()+3600000);
  for (const provider of ["google","github"]) {
    await db.authIdentity.create({ data:{ ...binding, provider, subject:randomUUID(), activatedAt:new Date() } });
  }
  await db.emailVerification.create({ data:{ ...binding, passwordHash, codeHash:hash(secret()), challengeHash:hash(secret()), expiresAt } });
  await db.oAuthFlow.create({ data:{ tenantId, stateHash:hash(secret()), bindingHash:hash(secret()), nonceHash:hash(secret()),
    verifier:hash(secret()), provider:"google", callback:origin+"/callback", returnTo:"/", expiresAt } });
  const chat = await db.chat.create({ data:{ tenantId, title:"Sentinel", type:"GROUP", createdById:user.id } });
  await db.chatMember.create({ data:{ ...binding, chatId:chat.id, role:"OWNER" } });
  await db.message.create({ data:{ tenantId, chatId:chat.id, senderId:user.id, text:randomUUID() } });
  const snapshot = async () => Promise.all(["authIdentity","emailVerification","oAuthFlow","chat","chatMember","message"]
    .map(name => db[name].findMany({ where:{ tenantId }, ...(name==="authIdentity"?{orderBy:[{provider:"asc"},{subject:"asc"}]}:{}) })));
  const oauthOnly = await account({passwordHash:null});
  await db.authIdentity.create({data:{tenantId,userId:oauthOnly.id,provider:"github",subject:randomUUID()}});
  const before = await snapshot();
  const first = await issue(user);
  const started = Date.now();

  await t.test("cooldown, normalized address and explicit organization", async () => {
    await ask(user.email);
    assert.equal((await inbox(user.email)).length, 1);
    assert.equal(await db.passwordRecovery.count({ where:{ tenantId:other } }), 0);
    await reset(first, randomUUID(), 400, { organizationSlug:other });
    assert.deepEqual(await read(twin), twin);
  });
  await t.test("unknown or foreign locator has no tenant audit", async () => {
    const foreign = await account({ tenantId:other });
    const count = await db.auditLog.count({ where:{ tenantId } });
    await ask(foreign.email);
    await ask(user.email,randomUUID());
    await ask(address());
    assert.equal(await db.auditLog.count({ where:{ tenantId } }), count);
    assert.equal((await inbox(foreign.email)).length,0);
    assert.equal(await db.passwordRecovery.count({ where:{ tenantId:other } }),0);
  });
  for (const patch of [{status:"INVITED"},{status:"SUSPENDED"},{status:"REVOKED"},{passwordHash:null},{tenantId:suspended}]) {
    await t.test("generic response and no challenge for " + (patch.status ?? (patch.tenantId?"suspended tenant":"OAuth-only")), async () => {
      const bad = patch.passwordHash === null ? oauthOnly : await account(patch);
      await ask(bad.email,bad.tenantId);
      assert.equal((await inbox(bad.email)).length,0);
      assert.equal(await db.passwordRecovery.count({where:{userId:bad.id}}),0);
      assert.deepEqual(await read(bad), bad);
    });
  }
  await t.test("strict signed JSON and invalid links",async () => {
    await recovery("request",{email:user.email},403,undefined,false);
    for(const email of [12,null,"bad","x".repeat(4200)]) await recovery("request",{email},400);
    await recovery("request",{email:user.email,tenantId},400);
    for(const value of [null,12,"bad",secret()+"x"]) await reset(value);
    for(const value of [" ".repeat(20),"x".repeat(129),12]) await reset(first,value);
    assert.equal(await reset(secret()),await reset("bad"));
  });
  for (const failure of ["malformed","503","timeout"]) {
    await t.test("fail closed on mail " + failure,async () => {
      const target = await account();
      try {
        await control({failDelivery:failure==="503",recoveryFailure:failure});
        await ask(target.email);
        await waitFor(async () => (await audit(target)).some(a=>a.metadata.result==="delivery_failed"));
        assert.equal(await lookup(target),null);
        assert.equal((await inbox(target.email)).length,0);
      } finally { await control({}); }
    });
  }
  for(const [name,patch] of Object.entries({
    disabled:{status:"SUSPENDED"}, pending:{status:"INVITED"}, removed:{passwordHash:null},
    changed:{passwordHash:await argon2.hash(randomUUID())}, version:{tokenVersion:9},
    expired:null, suspended:null,
  })) {
    await t.test("reset rechecks " + name,async () => {
      const target = await account();
      const raw = await issue(target);
      if (patch) await db.user.update({where:{id:target.id},data:patch});
      if(name==="expired") await db.passwordRecovery.update({where:{secretHash:hash(raw)},data:{expiresAt:new Date(0)}});
      const tenantStatus = status => db.tenant.update({where:{id:tenantId},data:{status}});
      if(name==="suspended") await tenantStatus("SUSPENDED");
      try {
        const previous = await read(target);
        await reset(raw);
        assert.deepEqual(await read(target),previous);
        assert.equal((await lookup(target)).consumedAt,null);
      } finally { if(name==="suspended") await tenantStatus("ACTIVE"); }
    });
  }
  await t.test("account, challenge and IP windows",async () => {
    const email = address(), token = secret();
    for(let i=0;i<4;i++) await ask(email);
    await ask(email,tenantId,429);
    for(let i=0;i<5;i++) await reset(token);
    await reset(token,randomUUID(),429);
    const client = ip();
    for(let i=0;i<=20;i++) {
      await ask(address(),tenantId,i===20?429:202,client);
      await reset(secret(),randomUUID(),i===20?429:400,{},client);
    }
  });
  await t.test("new request supersedes old link after real cooldown", async () => {
    await delay(Math.max(0,61000-(Date.now()-started)));
    const next = await issue(user);
    assert.ok(next !== first);
    await reset(first);
    assert.deepEqual(await read(user),user);
    assert.deepEqual(await snapshot(),before);
  });
  await t.test("concurrent consumers, replay, revocation and explicit login", async () => {
    const token = (await inbox(user.email)).at(-1).text.match(/#reset=([\w-]+)/)[1];
    const login = password => post("login",{email:user.email,password,organizationSlug:tenantId});
    const sessions = [];
    for(let i=0;i<2;i++){
      const res = await login(oldPassword);
      assert.equal(res.status,200);
      sessions.push((await res.json()).tokens);
    }
    const passwords = [randomUUID(),randomUUID()];
    const statuses = await Promise.all(passwords.map(async password => (await post("recovery/reset",{
      secret:token,password,origin,organizationSlug:tenantId,
    })).status));
    assert.deepEqual([...statuses].sort(),[204,400]);
    const password = passwords[statuses.indexOf(204)];
    const current = await read(user);
    assert.equal(current.tokenVersion,8);
    assert.ok(await argon2.verify(current.passwordHash,password));
    assert.deepEqual(current,{...user,passwordHash:current.passwordHash,tokenVersion:8,updatedAt:current.updatedAt});
    assert.ok((await lookup(user)).consumedAt);
    await reset(token);
    assert.deepEqual(await read(user),current);
    assert.deepEqual(await read(twin),twin);
    assert.deepEqual(await snapshot(),before);
    const stale = new AuthService(db,{},new ConfigService({JWT_ACCESS_TTL_SECONDS:60,REFRESH_TOKEN_TTL_DAYS:1}));
    await assert.rejects(stale.createSession(user),error=>error.getStatus()===401);
    assert.equal(await db.refreshToken.count({where:{...binding,revokedAt:null}}),0);
    for(const {accessToken,refreshToken} of sessions){
      assert.equal((await fetch(base+"me",{headers:{authorization:"Bearer "+accessToken}})).status,401);
      assert.equal((await post("refresh",{refreshToken})).status,401);
    }
    assert.equal((await login(oldPassword)).status,401);
    assert.equal((await login(password)).status,200);
    const events = await audit(user);
    assert.equal(events.filter(a=>a.metadata.result==="success").length,1);
    for(const event of events.filter(a=>a.action.startsWith("auth.recovery."))){
      assert.ok(event.metadata.requestId);
      assert.deepEqual(Object.keys(event.metadata).sort(),["requestId","result"]);
      for(const value of [key,token,hash(token),first,password,user.email,passwordHash]) assert.ok(!JSON.stringify(event).includes(value));
    }
  });
});
