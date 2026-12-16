import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { createHmac } from "node:crypto";

async function load(path) {
  const source = await readFile(new URL("../" + path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  });
  return import("data:text/javascript;base64," + Buffer.from(outputText).toString("base64"));
}
const { nestBff } = await load("worker/nest-bff.ts");
const origin = "https://preview.test";
const env = {
  DCHAT_AUTH_SECRET: "a".repeat(36),
  DCHAT_PUBLIC_ORIGIN: origin,
  DCHAT_NEST_API_ORIGIN: "https://api.test",
};
env.DCHAT_NEST_ORGANIZATION_SLUG = "alpha";
const path = "/api/nest/auth/recovery/";
const headers = { origin, "x-dchat-bff": "1", "content-type": "application/json", cookie:"dchat-nest-local=private" };
const ask = { email: "Alice@example.test" };
const reset = { secret:"a".repeat(43), password:"long-new-password" };
function call(op, payload, extra={}, method="POST") {
  return nestBff(new Request(origin+path+op,{method,headers:{...headers,...extra},
    body:method==="POST"?JSON.stringify(payload):undefined}), env);
}

test("recovery BFF sends only signed organization context without session and filters headers",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async (url,init)=>{
    const op=url.endsWith("/request")?"request":"reset";
    assert.equal(url,env.DCHAT_NEST_API_ORIGIN+"/api/v1/auth/recovery/"+op);
    assert.equal(init.redirect,"manual");
    assert.ok(init.signal);
    assert.equal(init.headers["x-dchat-proof"],createHmac("sha256",env.DCHAT_AUTH_SECRET)
      .update("recovery:"+op+":"+init.body).digest("hex"));
    assert.deepEqual(JSON.parse(init.body),{...(op==="request"?ask:reset),organizationSlug:"alpha",origin});
    assert.ok(!init.headers.cookie && !init.headers.authorization);
    const upstream={"set-cookie":"bad=x",location:"https://bad.test","access-control-allow-origin":"*"};
    return op==="request"?Response.json({accepted:true},{status:202,headers:upstream}):new Response(null,{status:204,headers:upstream});
  });
  for(const [op,data,status] of [["request",ask,202],["reset",reset,204]]){
    const res=await call(op,data);
    assert.equal(res.status,status);
    assert.equal(res.headers.get("cache-control"),"private, no-store");
    assert.equal(res.headers.get("referrer-policy"),"no-referrer");
    for(const key of ["set-cookie","location","access-control-allow-origin"]) assert.ok(!res.headers.has(key));
    assert.equal(await res.text(),status===202?'{"accepted":true}':"");
  }
  assert.equal(mock.mock.callCount(),2);
});

test("recovery rejects CSRF, routing and malformed input before upstream",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.error());
  for(const args of [
    ["request",ask,{origin:"https://evil.test"}],["reset",reset,{"x-dchat-bff":""}],
    ["request",ask,{"sec-fetch-site":"cross-site"}],["request",ask,{},"GET"],
    ["request?x",ask],["request/extra",ask],["reset",reset,{"content-type":"text/plain"}],
    ["request",{...ask,organizationSlug:"foreign"}],["request",{email:"x".repeat(9000)}],
    ["reset",{...reset,tenantId:"evil"}],["request",{email:12}],["reset",null],
  ]){
    const res=await call(...args);
    assert.ok(res.status>=400);
    assert.ok(!res.headers.has("set-cookie"));
  }
  assert.equal(mock.mock.callCount(),0);
});

test("recovery never forwards upstream tokens, identifiers, redirect or errors",async t=>{
  let status;
  t.mock.method(globalThis,"fetch",async()=>Response.json({accepted:true,tokens:{accessToken:"private-value"},email:ask.email},
    {status,headers:{"set-cookie":"private-value",location:"https://bad.test"}}));
  for(status of [200,202,303,400,429,503]){
    for(const [op,data] of [["request",ask],["reset",reset]]){
      const res=await call(op,data);
      assert.ok(res.status>=400);
      assert.ok(!res.headers.has("set-cookie")&&!res.headers.has("location"));
      assert.doesNotMatch(await res.text(),/private-value|Alice|tokens/);
    }
  }
});

test("recovery secret, expiry, context and credential version",async()=>{
  const { issueRecovery, credential, digest, validReset, recoveryUrl }=await load("apps/api/src/auth/recovery-protocol.ts");
  const user={tenantId:"one",id:"u",tokenVersion:2,passwordHash:"old",email:ask.email};
  const key=env.DCHAT_AUTH_SECRET;
  const {secret,row}=issueRecovery(user,key,origin);
  assert.equal(Buffer.from(secret,"base64url").length,32);
  assert.notEqual(secret,issueRecovery(user,key,origin).secret);
  assert.equal(row.secretHash,digest(secret));
  assert.equal(row.purpose,"password-reset");
  assert.ok(row.expiresAt>Date.now()&&row.expiresAt-Date.now()<=900000);
  assert.ok(!JSON.stringify(row).includes(secret));
  for(const patch of [{tenantId:"b"},{id:"v"},{passwordHash:"new"},{tokenVersion:3},{email:"a@b.test"}])
    assert.notEqual(row.credential,credential({...user,...patch},key,origin));
  assert.notEqual(row.credential,credential(user,key,"https://other.test"));
  const link=new URL(recoveryUrl(origin,secret));
  assert.equal(link.hash,"#reset="+secret);
  assert.equal(link.origin+link.pathname+link.search,origin+"/");
  assert.ok(validReset(secret,"x".repeat(12))&&validReset(secret,"x".repeat(128)));
  for(const password of ["x".repeat(11)," ".repeat(20),"x".repeat(129),123,null]) assert.ok(!validReset(secret,password));
  for(const token of [null,secret+"x","invalid",secret.slice(1)]) assert.ok(!validReset(token,reset.password));
});

test("recovery origin and bounded provider reply", async () => {
  const { publicOrigin, mailAccepted } = await load("apps/api/src/auth/recovery-protocol.ts");
  assert.ok(publicOrigin(origin, origin));
  for (const bad of [origin+"/path", "http://preview.test", origin+"@other.test", "null", "https://other.test"])
    assert.ok(!publicOrigin(bad, origin));
  assert.ok(await mailAccepted(Response.json({id:"message-1"})));
  for (const response of [Response.json({}), Response.json({id:"ok",error:"failed"}),
    Response.json({id:"x".repeat(9000)}), Response.json({id:"ok"},{status:500}),
    new Response("bad",{headers:{"content-type":"application/json"}}), new Response(null)])
    assert.equal(await mailAccepted(response), false);
});

// Transpile the same Nest classes as the application, supplying explicit test doubles
// for injected collaborators. Keep global require, timers and fetch unchanged.
async function authClass(name) {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const source = await readFile(new URL("../apps/api/src/auth/"+name+".ts",import.meta.url),"utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions:{
    experimentalDecorators:true, module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022,
  } });
  const protocol = await load("apps/api/src/auth/recovery-protocol.ts");
  const out = {};
  const resolve = id => id === "./recovery-protocol" ? protocol :
    id.endsWith("public.decorator") ? {Public:()=>()=>{}} : require(id);
  new Function("exports","require",outputText)(out,resolve);
  return out;
}

const config = { getOrThrow:key => key === "APP_ORIGIN" ? origin : env.DCHAT_AUTH_SECRET };
test("strict controller normalizes address, validates proof and masks failures", async () => {
  const {RecoveryController} = await authClass("recovery.controller");
  const body = {organizationSlug:"alpha",origin,email:"  Alice@example.test "};
  const request = data => ({ip:"127.0.0.1",id:"r1",headers:{"x-dchat-proof":createHmac("sha256",env.DCHAT_AUTH_SECRET)
    .update("recovery:request:"+JSON.stringify(data)).digest("hex")}});
  let received;
  const controller = new RecoveryController({request:input=>{received=input;}},config);
  assert.deepEqual(await controller.request(body,request(body)),{accepted:true});
  assert.equal(received.email,"alice@example.test");
  assert.equal(received.organizationSlug,"alpha");
  for (const patch of [{email:12},{email:"bad"},{tenantId:"other"},{organizationSlug:" bad"}]){
    const data = {...body,...patch};
    await assert.rejects(controller.request(data,request(data)),e=>e.getStatus()===400);
  }
  await assert.rejects(controller.request({...body,organizationSlug:"other"},request(body)),e=>e.getStatus()===403);
  const broken = new RecoveryController({request:()=>{throw new Error("private-value");}},config);
  await assert.rejects(broken.request(body,request(body)),e=>e.getStatus()===503&&!e.message.includes("private-value"));
});

test("request scope, keyed cooldown and unknown account never send or audit", async () => {
  const {RecoveryService} = await authClass("recovery.service");
  const limits = [];
  let reads = 0;
  const db = { user:{findMany:async ({where,take})=>{
    assert.deepEqual(where,{email:ask.email,tenant:{slug:"alpha"}});
    assert.equal(take,2);
    return ++reads===1 ? [] : [{id:"1"},{id:"2"}];
  }} };
  const redis = {consumeFixedWindow:(key,max,ttl)=>{
    assert.ok(!key.includes(ask.email));
    limits.push([max,ttl]);
    return {allowed:limits.length<9};
  }};
  const service = new RecoveryService(db,redis,config,{assertConfigured(){}});
  const input = {...ask,organizationSlug:"alpha",ip:"127.0.0.1"};
  for(let i=0;i<3;i++) await service.request(input);
  assert.equal(reads,2);
  assert.deepEqual(limits.slice(0,3),[[20,60],[4,3600],[1,60]]);
  await assert.rejects(service.request(input),e=>e.getStatus()===429);
});

test("atomic claim requires delivery, purpose, binding, freshness and exactly one row", async () => {
  const {RecoveryService} = await authClass("recovery.service");
  const {credential} = await load("apps/api/src/auth/recovery-protocol.ts");
  const service = new RecoveryService({}, {}, config, {});
  const now = new Date();
  const user = {id:"u",tenantId:"t",passwordHash:"hash",tokenVersion:5,email:ask.email};
  for(const count of [0,1,2]){
    const tx = {passwordRecovery:{updateMany:async args=>{
      assert.deepEqual(args,{where:{userId:"u",tenantId:"t",secretHash:"test",purpose:"password-reset",
        credential:credential(user,env.DCHAT_AUTH_SECRET,origin),consumedAt:null,sentAt:{not:null},expiresAt:{gt:now}},
        data:{consumedAt:now}});
      return {count};
    }}};
    assert.equal(await service.consume(tx,user,origin,"test",now),count===1);
  }
});
