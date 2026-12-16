import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { createHash } from "node:crypto";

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
const path = "/api/nest/auth/oauth/github/";
const state = "a".repeat(43);
const binding = "b".repeat(43);
const callback = origin + path + "callback";
const cookie = "__Secure-dchat-github=" + state + "." + binding;
const start = () =>
  nestBff(
    new Request(origin + path + "start", {
      method: "POST",
      headers: { origin, "x-dchat-bff": "1" },
    }),
    env,
  );
const finish = (url = callback, value = cookie) =>
  nestBff(
    new Request(url + "?state=" + state + "&code=sample", {
      headers: { cookie: value, "sec-fetch-site": "cross-site" },
    }),
    env,
  );

test("GitHub BFF restricts temporary cookie, clears it and seals only the application session", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal);
    assert.ok(url.startsWith("https://api.test/api/v1/auth/oauth/github/"));
    const data = JSON.parse(init.body);
    assert.equal(data.callback, callback);
    if (url.endsWith("/start"))
      return Response.json({
        state,
        binding,
        authorization: "https://github.com/login/oauth/authorize?state=" + state,
      });
    assert.equal(data.binding, binding);
    return Response.json(
      {
        user: { id: "user", tenantId: "tenant" },
        returnTo: "/chat",
        tokens: {
          accessToken: "sample-access",
          refreshToken: "sample-refresh",
          refreshTokenExpiresAt: new Date(Date.now() + 60000),
        },
      },
      {
        headers: {
          "set-cookie": "upstream=bad",
          location: "https://other.invalid",
          "access-control-allow-origin": "*",
        },
      },
    );
  });
  const first = await start();
  assert.equal(first.status, 200);
  assert.equal(
    first.headers.get("set-cookie"),
    cookie + "; Max-Age=600; HttpOnly; SameSite=Lax; Path=" + path + "callback; Secure",
  );
  assert.ok(!(await first.text()).includes(binding));
  const result = await finish();
  assert.equal(result.status, 303);
  assert.equal(result.headers.get("location"), "/chat");
  assert.equal(result.headers.get("access-control-allow-origin"), null);
  const fields = result.headers.getSetCookie();
  assert.equal(fields.length, 2);
  assert.match(fields[0], /dchat-github=; Max-Age=0/);
  assert.match(
    fields[1],
    /^__Secure-dchat-nest=.+; Max-Age=\d+; HttpOnly; SameSite=Strict; Path=\/api\/nest; Secure$/,
  );
  assert.doesNotMatch(fields.join(" "), /sample-|upstream|Domain=/);
});

test("GitHub callback rejects mismatched origin, state, duplicates and absent cookies locally", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected");
  });
  for (const result of [
    await finish(callback, ""),
    await finish(callback, cookie.replace("github", "google")),
    await finish(callback, cookie.replace(state, binding)),
    await finish(callback.replace("preview", "wrong")),
    await finish(callback + "?state=duplicate"),
  ]) {
    assert.match(result.headers.get("set-cookie"), /dchat-github=; Max-Age=0/);
    assert.doesNotMatch(result.headers.get("set-cookie"), /dchat-nest/);
    assert.ok(!result.headers.get("location")?.startsWith("http"));
  }
  assert.equal(mock.mock.callCount(), 0);
});

test("GitHub BFF refuses arbitrary redirects and closed provider configuration", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.redirect("https://elsewhere.test", 302));
  assert.equal((await start()).status, 502);
  const result = await finish();
  assert.match(result.headers.get("location"), /^\/\?authError=/);
  assert.match(result.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal(
    (await nestBff(new Request(origin + path + "start", { method: "POST" }), env)).status,
    403,
  );
});


function githubEnv(id) {
  return {
    APP_ORIGIN: origin,
    DCHAT_NEST_GITHUB_CLIENT_ID: id,
    DCHAT_NEST_GITHUB_CLIENT_SECRET: "a".repeat(40),
    DCHAT_NEST_GITHUB_CALLBACK: callback,
  };
}

for (const id of ["Iv1.8a61f9b3a7aba766", "Ov23li12345678901234"]) {
  test("GitHub preserves exact client_id in authorization URL: " + id, async () => {
    const { githubConfig, createGitHubFlow } = await load("apps/api/src/auth/google-protocol.ts");
    const settings = githubConfig(githubEnv(id));
    assert.ok(settings);
    assert.equal(settings.id, id);
    const flow = createGitHubFlow(settings, env.DCHAT_AUTH_SECRET, "tenant", "/chat");
    assert.deepEqual(new URL(flow.authorization).searchParams.getAll("client_id"), [id]);
  });
}

test("GitHub client ID length and separators fail closed without changing Google rules", async () => {
  const { githubConfig, googleConfig } = await load("apps/api/src/auth/google-protocol.ts");
  for (const id of ["Ab_c.123", "a".repeat(255)]) {
    assert.equal(githubConfig(githubEnv(id))?.id, id);
  }
  for (const id of [
    undefined, "", "1234567", "a".repeat(256), "........", "abc..def", ".abcdefgh", "abcdefgh.",
    " abcdefgh", "abcdefgh ", "abc defgh", "abc\tdefgh", "abcdefgh\n", "a\rbcdefgh", "abc\0defgh",
    "https://example.test", "abc%2edef", "abc/defgh", "abc\\defgh", "abc?defgh", "abc#defgh",
    "abc&x=123", "abc:defgh", "abc@defgh", "abc+defgh", "abc\u200bdefgh", "abc。defgh",
  ]) {
    assert.equal(githubConfig(githubEnv(id)), null, JSON.stringify(id));
  }
  assert.equal(googleConfig({
    APP_ORIGIN: origin,
    DCHAT_NEST_GOOGLE_CLIENT_ID: "Iv1.8a61f9b3a7aba766",
    DCHAT_NEST_GOOGLE_CLIENT_SECRET: "a".repeat(40),
    DCHAT_NEST_GOOGLE_CALLBACK: origin + "/api/nest/auth/oauth/google/callback",
  }), null);
});

test("GitHub configuration, PKCE and provider-specific authenticated context", async () => {
  const { githubConfig, createGitHubFlow, openVerifier, githubLimit } = await load("apps/api/src/auth/google-protocol.ts");
  const config = {
    DCHAT_NEST_GITHUB_CLIENT_ID: "Ov23li12345678901234", DCHAT_NEST_GITHUB_CLIENT_SECRET: "a".repeat(40),
    DCHAT_NEST_GITHUB_CALLBACK: callback, APP_ORIGIN: origin,
  };
  for (const patch of [{ DCHAT_NEST_GITHUB_CLIENT_ID: "" }, { DCHAT_NEST_GITHUB_CLIENT_SECRET: " " },
    { DCHAT_NEST_GITHUB_CALLBACK: callback+"?x" }, { APP_ORIGIN: "https://other.invalid" },
    { DCHAT_REGISTRATION_APPROVAL: "unknown" }]) assert.equal(githubConfig({...config,...patch}), null);
  const settings = githubConfig(config);
  assert.ok(settings);
  assert.equal(githubLimit.max,120);
  assert.equal(githubLimit.groupId,"github-preview");
  for (const target of ["//evil", "/%2fother", "/api", "/a\\b", "javascript:x", "data:x"]) {
    const flow = createGitHubFlow(settings, env.DCHAT_AUTH_SECRET, "tenant", target);
    const {row,authorization} = flow;
    const url = new URL(authorization);
    const q = url.searchParams;
    assert.equal(url.origin+url.pathname,"https://github.com/login/oauth/authorize");
    assert.equal(q.get("scope"),"read:user user:email");
    assert.equal(q.get("response_type"),"code");
    assert.equal(q.get("redirect_uri"),callback);
    assert.equal(q.get("state"),flow.state);
    assert.equal(q.has("nonce"),false);
    assert.equal(q.get("code_challenge_method"),"S256");
    const verifier = openVerifier(row,env.DCHAT_AUTH_SECRET);
    assert.equal(q.get("code_challenge"),createHash("sha256").update(verifier).digest("base64url"));
    assert.equal(row.returnTo,"/");
    assert.ok(row.expiresAt>Date.now() && row.expiresAt-Date.now()<=600000);
    for(const s of [flow.state,flow.binding,verifier]) assert.ok(!JSON.stringify(row).includes(s));
    for(const k of ["provider","tenantId","returnTo","stateHash","callback","bindingHash","nonceHash"])
      assert.throws(()=>openVerifier({...row,[k]:"modified"},env.DCHAT_AUTH_SECRET));
  }
});

test("GitHub requires canonical id and verified email, ignores public profile.email", async () => {
  const { githubProfile } = await load("apps/api/src/auth/github-protocol.ts");
  const fallback = {email:" Foo@Example.test ",verified:true};
  const primary = {email:"main@example.test",verified:true,primary:true};
  const p = {id:123,email:"ignored@example.test",login:"alice"};
  assert.deepEqual(githubProfile(p,[fallback,primary]),{sub:"123",displayName:"alice",email:primary.email});
  assert.equal(githubProfile({...p,id:"123"},[{...primary,verified:false},fallback]).email,"foo@example.test");
  for(const id of [null,undefined,0,-1,1.1,Number.MAX_SAFE_INTEGER+1,"001","-5","1e3","1".repeat(256),{},[]])
    assert.throws(()=>githubProfile({id},[primary]));
  for(const rows of [null,{},[],[null],[{...primary,verified:"true"}],[{...primary,email:"bad"}],
    [{...primary,email:""}],[{...primary,verified:false}]]) assert.throws(()=>githubProfile(p,rows));
});

test("GitHub exchange rejects malformed token, profile and email responses", async (t) => {
  const { exchangeGitHub } = await load("apps/api/src/auth/github-protocol.ts");
  const good = [{access_token:"test-only",token_type:"bearer"},{id:1},[{verified:true,email:"ok@example.test"}]];
  let queue;
  t.mock.method(globalThis,"fetch",async()=>queue.shift());
  const run = () => exchangeGitHub({id:"mock",secret:"mock",callback},"code","verifier");
  for (let i=0;i<3;i++) {
    for(const bad of [Response.redirect(origin),new Response("{}"),Response.json({error:"private-detail"}),
      Response.json({data:"x".repeat(65537)}),new Response("{",{headers:{"content-type":"application/json"}}),
      new Response(null,{status:503})]) {
      queue=good.map(v=>Response.json(v));
      queue[i]=bad;
      await assert.rejects(run,/GitHub response rejected/);
    }
  }
});

test("GitHub cancellation, duplicate code and mixed code/error never establish a session",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async (_,init)=>{
    assert.equal(JSON.parse(init.body).code,null);
    return Response.json({error:"redacted"},{status:403});
  });
  for(const query of ["error=access_denied","code=x&code=y","code=x&error=no"]) {
    const response=await nestBff(new Request(callback+"?state="+state+"&"+query,{headers:{cookie}}),env);
    assert.equal(response.headers.get("location"),"/?authError=OAUTH_FLOW_INVALID");
    assert.equal(response.headers.get("referrer-policy"),"no-referrer");
    assert.match(response.headers.get("set-cookie"),/dchat-github=; Max-Age=0/);
    assert.doesNotMatch(response.headers.get("set-cookie"),/dchat-nest/);
  }
  assert.equal(mock.mock.callCount(),3);
});
