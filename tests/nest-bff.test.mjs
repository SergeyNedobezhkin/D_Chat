import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const src = await readFile(new URL("../worker/nest-bff.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
});
const { nestBff } = await import("data:text/javascript;base64," + Buffer.from(outputText).toString("base64"));
const origin = "https://web.test";
const env = {
  DCHAT_AUTH_SECRET: "a".repeat(36),
  DCHAT_PUBLIC_ORIGIN: origin,
  DCHAT_NEST_API_ORIGIN: "https://api.test",
};
const user = { id: "alice", tenantId: "team1" };
function issue() {
  return Response.json({ user, tokens: {
    accessToken: "sample-access", refreshToken: "sample-refresh",
    refreshTokenExpiresAt: new Date(Date.now() + 600000).toISOString(),
  }});
}
function call(path, cookie = "", extra = {}, config = env) {
  return nestBff(new Request(origin + "/api/nest/" + path, {
    method: path === "auth/me" ? "GET" : "POST",
    headers: { origin, cookie, "x-dchat-bff": "1", ...extra },
  }), config);
}
async function login() {
  const result = await call("auth/login");
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { user });
  const field = result.headers.get("set-cookie");
  assert.match(field, /^__Secure-dchat-nest=.+; Max-Age=\d+; HttpOnly; SameSite=Strict; Path=\/api\/nest; Secure$/);
  assert.doesNotMatch(field, /sample-|Domain=/);
  return field.split(";")[0];
}

test("BFF only forwards authenticated requests for the current identity and origin", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls++;
    assert.doesNotMatch(url, /sample-/);
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers.has("cookie"), false);
    if (url.endsWith("/login")) return issue();
    assert.equal(init.headers.get("authorization"), "Bearer sample-access");
    return Response.json(user);
  });
  assert.equal((await call("auth/me")).status, 401);
  assert.equal((await call("auth/login", "", {origin:"https://other.test"})).status, 403);
  assert.equal((await call("auth/login", "", {"x-dchat-bff":""})).status, 403);
  const cookie = await login();
  assert.equal((await call("auth/me", cookie, {"x-dchat-viewer":"team2:alice"})).status, 409);
  assert.equal((await call("auth/me", cookie, {}, {...env, DCHAT_PUBLIC_ORIGIN:"https://other.test"})).status, 401);
  const me = await call("auth/me", cookie);
  assert.equal(me.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await me.json(), user);
  assert.equal(calls, 2);
});

test("rotation, rejection, logout and revoke-all respect server result before cookie update", async t => {
  let status = 200;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/login")) return issue();
    if (url.endsWith("/refresh") || url.endsWith("/logout")) {
      assert.deepEqual(JSON.parse(init.body), {refreshToken:"sample-refresh"});
    }
    if (!status) throw new Error("network");
    if (status !== 200) return new Response(null, {status});
    return url.endsWith("/refresh") ? issue() : new Response(null, {status:204});
  });
  const cookie = await login();
  for (const path of ["auth/refresh","auth/logout","auth/sessions/revoke-all"]) {
    for (status of [0,503]) {
      const failure = await call(path, cookie);
      assert.equal(failure.status, status || 502);
      assert.equal(failure.headers.has("set-cookie"), false);
    }
    status = 200;
    const ok = await call(path, cookie);
    if (path.endsWith("refresh")) {
      assert.deepEqual(await ok.json(), {user});
      assert.notEqual(ok.headers.get("set-cookie").split(";")[0], cookie);
      status = 401;
      assert.match((await call(path, cookie)).headers.get("set-cookie"), /Max-Age=0/);
    } else {
      assert.equal(ok.status, 204);
      assert.match(ok.headers.get("set-cookie"), /Max-Age=0/);
    }
  }
});

test("denied admin PATCH drains small fixed bodies before 403 without proxying", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () => Response.error());
  const body = JSON.stringify({approve:"oauth"});
  for (const [source, marker, length, consumed] of [
    ["https://other.invalid", "1", body.length, true],
    [origin, "", body.length, true],
    [origin, "", 4097, false],
  ]) {
    const req = new Request(origin + "/api/nest/admin/users/" + crypto.randomUUID(), {
      method:"PATCH", body:length > 4096 ? "x".repeat(length) : body,
      headers:{ origin:source, "x-dchat-bff":marker, "content-type":"application/json", "content-length":String(length) },
    });
    const res = await nestBff(req,env);
    assert.equal(res.status,403);
    assert.deepEqual(await res.json(),{code:"BFF_403"});
    assert.equal(res.headers.has("set-cookie"),false);
    assert.equal(req.bodyUsed,consumed);
  }
  assert.equal(mock.mock.callCount(),0);
});

test("overview uses authenticated GET and strips upstream headers", async t => {
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    if(url.endsWith("/login")) return issue();
    assert.equal(url,"https://api.test/api/v1/admin/overview");
    assert.equal(init.headers.get("authorization"),"Bearer sample-access");
    return Response.json({overview:{}},{headers:{
      "set-cookie":"test=unsafe","access-control-allow-origin":"*",location:"https://api.test",
    }});
  });
  const result = await nestBff(new Request(origin+"/api/nest/admin/overview",{
    headers:{origin,cookie:await login(),"x-dchat-bff":"1"},
  }),env);
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{overview:{}});
  assert.match(result.headers.get("cache-control"),/no-store/);
  for(const name of ["set-cookie","access-control-allow-origin","location"]) assert.equal(result.headers.has(name),false);
});

test("admin chat catalog only proxies authenticated list GET with allowlisted parameters",async t=>{
  const list=origin+"/api/nest/admin/chats";
  const query="?q=test&type=DIRECT&scope=INTERNAL&limit=2";
  let reads=0;
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    if(url.endsWith("/login")) return issue();
    reads++;
    assert.equal(url,"https://api.test/api/v1/admin/chats"+query);
    assert.equal(init.headers.get("authorization"),"Bearer sample-access");
    return Response.json({chats:[],cursor:null},{headers:{location:"https://api.test",
      "set-cookie":"x=1","access-control-allow-origin":"*"}});
  });
  const headers={origin,cookie:await login(),"x-dchat-bff":"1"};
  const get=(suffix,init={})=>nestBff(new Request(list+suffix,{headers,...init}),env);
  assert.equal((await get("",{headers:{origin}})).status,401);
  for(const suffix of ["?offset=1","?q=x&q=y","?scope=internal","?type=TEST","?limit=101","?cursor="]){
    assert.equal((await get(suffix)).status,400);
  }
  assert.equal((await get("/id")).status,404);
  assert.equal((await get("",{method:"POST"})).status,405);
  const response=await get(query);
  assert.equal(response.status,200);
  assert.match(response.headers.get("cache-control"),/no-store/);
  for(const key of ["location","set-cookie","access-control-allow-origin"]) assert.equal(response.headers.get(key),null);
  assert.equal(reads,1);
});

test("subscriptions require the authenticated same-origin browser, no query strings",async t=>{
  let writes=0;
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    if(url.endsWith("/login")) return issue();
    assert.equal(url,env.DCHAT_NEST_API_ORIGIN+"/api/v1/notifications/subscriptions");
    assert.equal(init.headers.get("authorization"),"Bearer sample-access");
    writes++;
    return Response.json({removed:true});
  });
  const path="notifications/subscriptions",cookie=await login();
  assert.equal((await call(path)).status,401);
  assert.equal((await call(path,cookie,{origin:"https://other.test"})).status,403);
  assert.equal((await call(path,cookie,{"x-dchat-bff":"0"})).status,403);
  assert.equal((await call(path+"?x=1",cookie)).status,400);
  const response=await call(path,cookie);
  assert.match(response.headers.get("cache-control"),/no-store/);
  assert.equal(response.status,200);
  assert.equal(writes,1);
});

test("realtime ticket is private, POST only, origin bound and never exposes upstream credentials",async t=>{
 const ticket="X".repeat(43),path="realtime/ticket",config={...env,DCHAT_REALTIME_ORIGIN:"https://socket.test"};
 t.mock.method(globalThis,"fetch",async(url,init)=>{
   if(url.endsWith("/login"))return issue();
   assert.equal(url,env.DCHAT_NEST_API_ORIGIN+"/api/v1/"+path);
   assert.equal(init.headers.get("authorization"),"Bearer sample-access");
   assert.match(init.headers.get("x-dchat-proof"),/^[0-9a-f]{64}$/);
   return Response.json({ticket,accessToken:"leak",origin:"https://evil.test"})
 });
 const cookie=await login();
 for(const bad of ["https://*.test","https://socket.test/a","http://socket.test","https://socket.test?abc","ws://socket.test"]){
   assert.equal((await call(path,cookie,{},{...config,DCHAT_REALTIME_ORIGIN:bad})).status,503);
 }
 assert.equal((await call(path,cookie,{origin:"https://other.test"},config)).status,403);
 assert.equal((await call(path,cookie,{"x-dchat-bff":""},config)).status,403);
 assert.equal((await call(path,"",{},config)).status,401);
 const post=body=>nestBff(new Request(origin+"/api/nest/"+path,{method:"POST",body,headers:{cookie,origin,"x-dchat-bff":"1","content-length":String(body.length)}}),config);
 assert.equal((await post("")).status,200);
 assert.equal((await post("unexpected")).status,400);
 const result=await call(path,cookie,{},config);
 assert.equal(result.headers.get("cache-control"),"private, no-store");
 assert.deepEqual(await result.json(),{ticket,origin:config.DCHAT_REALTIME_ORIGIN,userId:user.id,tenantId:user.tenantId});
});
