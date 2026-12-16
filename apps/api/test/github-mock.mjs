// Test-only Node preload. No provider override is available in the application.
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import assert from "node:assert/strict";

if (
  process.env.NODE_ENV === "production" ||
  process.env.DCHAT_AUTH_SECRET !== "integration-only-secret-for-disposable-services"
) {
  throw Error("Disposable GitHub fixture only");
}
const dottedClient = "Iv1.8a61f9b3a7aba766";
let client = dottedClient;
const secret = "github-fixture-secret";
const callback = "http://localhost:13300/api/nest/auth/oauth/github/callback";
Object.assign(process.env, {
  DCHAT_NEST_GITHUB_CLIENT_ID: client,
  DCHAT_NEST_GITHUB_CLIENT_SECRET: secret,
  DCHAT_NEST_GITHUB_CALLBACK: callback,
});
const codes = new Map(), profiles = new Map();
const original = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).includes("github.com")) return original(url, init);
  assert.equal(init.redirect, "error");
  assert.ok(init.signal);
  if (url === "https://github.com/login/oauth/access_token") {
    const data = Object.fromEntries(init.body);
    const fixture = codes.get(data.code);
    codes.delete(data.code);
    if (!fixture) return new Response(null, {status:400});
    assert.equal(init.method, "POST");
    assert.equal(init.headers.accept, "application/json");
    assert.equal(init.headers["content-type"], "application/x-www-form-urlencoded");
    assert.deepEqual(Object.keys(data).sort(), ["client_id","client_secret","code","code_verifier","redirect_uri"]);
    assert.equal(data.client_id, client);
    assert.equal(data.client_secret, secret);
    assert.equal(data.redirect_uri, callback);
    assert.equal(createHash("sha256").update(data.code_verifier).digest("base64url"), fixture.challenge);
    const access = "github-fixture-access-" + randomUUID();
    profiles.set("Bearer " + access, fixture);
    return reply("token", fixture.mode, init.signal, {
      access_token: access, token_type: "bearer", refresh_token: "github-fixture-refresh-" + randomUUID(),
    });
  }
  assert.equal(init.headers.accept, "application/vnd.github+json");
  assert.equal(init.headers["x-github-api-version"], "2022-11-28");
  assert.equal(init.headers["user-agent"], "D-Chat");
  const key = init.headers.authorization;
  const {profile,mode,emails} = profiles.get(key);
  if (url === "https://api.github.com/user") return reply("user", mode, init.signal, profile);
  assert.equal(url, "https://api.github.com/user/emails");
  profiles.delete(key);
  return reply("emails", mode, init.signal, emails);
};

function reply(endpoint, mode, signal, data) {
  if (!mode?.startsWith(endpoint + ":")) return Response.json(data);
  const failure = mode.split(":")[1];
  if (failure === "timeout") return new Promise((_,reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), {once:true}));
  if (failure === "redirect") return Response.redirect("https://example.invalid/");
  if (failure === "malformed") return new Response("{", {headers:{"content-type":"application/json"}});
  if (failure === "oversized") return Response.json({data:"x".repeat(65537)});
  if (failure === "400" || failure === "503") return new Response(null, {status:Number(failure)});
  return Response.json({error:"private-detail"});
}

// Only the test runner can issue opaque, single-use fixture codes on loopback.
createServer(async (req, res) => {
  if (
    req.method !== "POST" ||
    req.url !== "/fixture" ||
    req.headers["content-type"] !== "application/json"
  ) {
    res.writeHead(404).end();
    return;
  }
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { policy, enabled, undotted, ...fixture } = JSON.parse(raw);
    if (typeof undotted === "boolean") {
      client = undotted ? "Ov23li12345678901234" : dottedClient;
      process.env.DCHAT_NEST_GITHUB_CLIENT_ID = client;
    }
    if (policy) process.env.DCHAT_REGISTRATION_APPROVAL = policy;
    if (typeof enabled === "boolean") process.env.DCHAT_NEST_GITHUB_CLIENT_ID = enabled ? client : "";
    const code = randomUUID();
    if (fixture.profile) codes.set(code, fixture);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ code }));
  } catch {
    res.writeHead(400).end();
  }
}).listen(3027, "127.0.0.1");
