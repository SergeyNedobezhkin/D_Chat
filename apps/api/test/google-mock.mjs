// Test-only Node preload. No provider override is available in the application.
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import assert from "node:assert/strict";

if (
  process.env.NODE_ENV === "production" ||
  process.env.DCHAT_AUTH_SECRET !== "integration-only-secret-for-disposable-services"
) {
  throw Error("Disposable Google fixture only");
}
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const client = "123-preview.apps.googleusercontent.com";
const secret = "fixture-secret";
const callback = "http://localhost:13300/api/nest/auth/oauth/google/callback";
Object.assign(process.env, {
  DCHAT_NEST_GOOGLE_CLIENT_ID: client,
  DCHAT_NEST_GOOGLE_CLIENT_SECRET: secret,
  DCHAT_NEST_GOOGLE_CALLBACK: callback,
  DCHAT_REGISTRATION_APPROVAL: "automatic",
});
const codes = new Map(),
  profiles = new Map();
const encode = (data) => Buffer.from(JSON.stringify(data)).toString("base64url");
const json = (data) => Response.json(data);
const original = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).includes("googleapis.com")) return original(url, init);
  assert.equal(init.redirect, "error");
  assert.ok(init.signal);
  if (url === "https://www.googleapis.com/oauth2/v3/certs") {
    return json({
      keys: [{ ...publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" }],
    });
  }
  if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
    const key = init.headers.authorization;
    const profile = profiles.get(key);
    profiles.delete(key);
    return json(profile ?? {});
  }
  assert.equal(url, "https://oauth2.googleapis.com/token");
  const data = Object.fromEntries(init.body);
  const fixture = codes.get(data.code);
  codes.delete(data.code);
  if (!fixture) return new Response(null, { status: 400 });
  const { mode, profile, nonce, challenge } = fixture;
  assert.equal(init.method, "POST");
  assert.equal(data.client_id, client);
  assert.equal(data.client_secret, secret);
  assert.equal(data.redirect_uri, callback);
  assert.equal(data.grant_type, "authorization_code");
  assert.equal(createHash("sha256").update(data.code_verifier).digest("base64url"), challenge);
  if (mode === "timeout")
    return new Promise((_, reject) =>
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }),
    );
  if (mode === "redirect") return Response.redirect("https://example.invalid/");
  if (mode === "malformed")
    return new Response("{", { headers: { "content-type": "application/json" } });
  if (mode === "oversized") return json({ data: "x".repeat(65537) });
  if (mode === "400" || mode === "503") return new Response(null, { status: Number(mode) });
  if (mode === "exchange") return json({ error: "invalid_grant" });
  const claims = {
    iss: mode === "issuer" ? "wrong" : "https://accounts.google.com",
    aud: mode === "audience" ? "wrong" : client,
    exp: mode === "expired" ? 1 : Math.floor(Date.now() / 1000) + 300,
    nonce: mode === "nonce" ? "wrong" : nonce,
    sub: mode === "subject" ? "wrong" : profile.sub,
  };
  const signed = encode({ alg: "RS256", kid: "fixture" }) + "." + encode(claims);
  const signature = sign("RSA-SHA256", Buffer.from(signed), privateKey).toString("base64url");
  const token = "fixture-access-" + randomUUID();
  profiles.set("Bearer " + token, profile);
  return json({
    access_token: token,
    token_type: "Bearer",
    id_token: signed + "." + (mode === "signature" ? "bad" : signature),
  });
};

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
    const { policy, enabled, ...fixture } = JSON.parse(raw);
    if (policy) process.env.DCHAT_REGISTRATION_APPROVAL = policy;
    if (typeof enabled === "boolean") process.env.DCHAT_NEST_GOOGLE_CLIENT_ID = enabled ? client : "";
    const code = randomUUID();
    if (fixture.profile) codes.set(code, fixture);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ code }));
  } catch {
    res.writeHead(400).end();
  }
}).listen(3026, "127.0.0.1");
