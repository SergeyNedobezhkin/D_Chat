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
const path = "/api/nest/auth/oauth/google/";
const state = "a".repeat(43);
const binding = "b".repeat(43);
const callback = origin + path + "callback";
const cookie = "__Secure-dchat-google=" + state + "." + binding;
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

test("Google BFF restricts temporary cookie, clears it and seals only the application session", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal);
    assert.ok(url.startsWith("https://api.test/api/v1/auth/oauth/google/"));
    const data = JSON.parse(init.body);
    assert.equal(data.callback, callback);
    if (url.endsWith("/start"))
      return Response.json({
        state,
        binding,
        authorization: "https://accounts.google.com/o/oauth2/v2/auth?state=" + state,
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
  assert.match(fields[0], /dchat-google=; Max-Age=0/);
  assert.match(
    fields[1],
    /^__Secure-dchat-nest=.+; Max-Age=\d+; HttpOnly; SameSite=Strict; Path=\/api\/nest; Secure$/,
  );
  assert.doesNotMatch(fields.join(" "), /sample-|upstream|Domain=/);
});

test("Google callback rejects mismatched origin, state, duplicates and absent cookies locally", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected");
  });
  for (const result of [
    await finish(callback, ""),
    await finish(callback, cookie.replace(state, binding)),
    await finish(callback.replace("preview", "wrong")),
    await finish(callback + "?state=duplicate"),
  ]) {
    assert.match(result.headers.get("set-cookie"), /dchat-google=; Max-Age=0/);
    assert.doesNotMatch(result.headers.get("set-cookie"), /dchat-nest/);
    assert.ok(!result.headers.get("location")?.startsWith("http"));
  }
  assert.equal(mock.mock.callCount(), 0);
});

test("Google BFF refuses arbitrary redirects and closed provider configuration", async (t) => {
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

test("Google service binds nonce and PKCE to a one-time flow and rejects nonlocal return paths", async () => {
  const { createGoogleFlow, openVerifier, localPath, googleConfig } = await load(
    "apps/api/src/auth/google-protocol.ts",
  );
  const settings = {
    DCHAT_NEST_GOOGLE_CLIENT_ID: "123-preview.apps.googleusercontent.com",
    DCHAT_NEST_GOOGLE_CLIENT_SECRET: "test-only",
    DCHAT_NEST_GOOGLE_CALLBACK: callback,
    APP_ORIGIN: origin,
  };
  assert.ok(googleConfig(settings));
  for (const key of Object.keys(settings)) assert.equal(googleConfig({ ...settings, [key]: "" }), null);
  for (const bad of [
    "//host",
    "https://host",
    "/\\host",
    "/%5chost",
    "/%252fhost",
    "data:text/plain,x",
    "javascript:alert(1)",
    "/\n/host",
    "/../x",
    "/api/nest/auth/oauth/google/callback",
  ]) {
    assert.equal(localPath(bad), "/");
  }
  assert.equal(localPath("/chat/x-1"), "/chat/x-1");
  const flow = createGoogleFlow(googleConfig(settings), env.DCHAT_AUTH_SECRET, "tenant", "/chat");
  const url = new URL(flow.authorization);
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  const q = url.searchParams;
  assert.equal(q.get("redirect_uri"), callback);
  assert.equal(q.get("scope"), "openid email profile");
  assert.equal(q.get("code_challenge_method"), "S256");
  const verifier = openVerifier(flow.row, env.DCHAT_AUTH_SECRET);
  assert.equal(q.get("code_challenge"), createHash("sha256").update(verifier).digest("base64url"));
  for (const secret of [flow.state, flow.binding, q.get("nonce"), verifier]) {
    assert.ok(secret.length >= 43);
    assert.ok(!JSON.stringify(flow.row).includes(secret));
  }
  assert.throws(() => openVerifier({ ...flow.row, tenantId: "other" }, env.DCHAT_AUTH_SECRET));
  assert.ok(flow.row.expiresAt.getTime() <= Date.now() + 600000);
});

test("Google UserInfo must match the signed subject and verified normalized email", async () => {
  const { verifiedProfile, readGoogle } = await load("apps/api/src/auth/google-protocol.ts");
  const user = { sub: "subject", email: " Owner@Example.Test ", email_verified: true, name: " Owner " };
  assert.deepEqual(verifiedProfile(user, user.sub), {
    sub: "subject",
    email: "owner@example.test",
    displayName: "Owner",
  });
  for (const field of [
    { sub: "" },
    { sub: "wrong" },
    { email_verified: "true" },
    { email: null },
    { email: "missing-domain" },
  ]) {
    assert.throws(() => verifiedProfile({ ...user, ...field }, user.sub));
  }
  for (const bad of [
    Response.json([]),
    Response.json(null),
    Response.json({ error: "x" }, { status: 400 }),
    new Response("{}"),
    Response.json({ value: "x".repeat(65536) }),
  ]) {
    await assert.rejects(readGoogle(bad));
  }
});

test("Google BFF validates the provider destination and local redirect independently", async (t) => {
  let payload = { state, binding, authorization: "https://other.invalid/?state=" + state };
  t.mock.method(globalThis, "fetch", async () => Response.json(payload));
  assert.equal((await start()).status, 502);
  for (const returnTo of [
    "//host",
    "https://other.invalid",
    "/%2Fhost",
    "/\\host",
    "javascript:x",
    "data:text/plain,x",
  ]) {
    payload = {
      returnTo,
      user: { id: "u", tenantId: "t" },
      tokens: {
        accessToken: "a",
        refreshToken: "r",
        refreshTokenExpiresAt: new Date(Date.now() + 300000),
      },
    };
    assert.equal((await finish()).headers.get("location"), "/");
  }
  payload = { pending: true };
  const result = await finish();
  assert.equal(result.headers.get("location"), "/?access=pending&provider=google");
  assert.doesNotMatch(result.headers.get("set-cookie"), /dchat-nest/);
});

test("Google authorization is disabled for malformed client, approval policy or callback", async () => {
  const { googleConfig } = await load("apps/api/src/auth/google-protocol.ts");
  const settings = {
    DCHAT_NEST_GOOGLE_CLIENT_ID: "123-preview.apps.googleusercontent.com",
    DCHAT_NEST_GOOGLE_CLIENT_SECRET: "test-only",
    DCHAT_NEST_GOOGLE_CALLBACK: callback,
    APP_ORIGIN: origin,
  };
  for (const fields of [
    { DCHAT_NEST_GOOGLE_CLIENT_ID: "foo" },
    { DCHAT_REGISTRATION_APPROVAL: "invalid" },
    { DCHAT_NEST_GOOGLE_CALLBACK: callback + "?x=3" },
    { DCHAT_NEST_GOOGLE_CALLBACK: callback.replace("https:", "http:") },
    { APP_ORIGIN: "https://different.test" },
  ])
    assert.equal(googleConfig({ ...settings, ...fields }), null);
});

test("Google BFF consumes cancelled callbacks and clears the temporary cookie", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async (_url, init) => {
    const data = JSON.parse(init.body);
    assert.equal(data.code, null);
    return Response.json({ message: "denied" }, { status: 403 });
  });
  const result = await nestBff(
    new Request(callback + "?state=" + state + "&error=access_denied", { headers: { cookie } }),
    env,
  );
  assert.equal(mock.mock.callCount(), 1);
  assert.match(result.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal(result.headers.get("location"), "/?authError=OAUTH_FLOW_INVALID");
  assert.equal(result.headers.get("cache-control"), "private, no-store");
});

test("Google BFF issues only one bounded start and rejects unsupported providers", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ data: "x".repeat(16385) }),
  );
  assert.equal((await start()).status, 502);
  const github = await nestBff(new Request(origin + "/api/nest/auth/oauth/github/start"), env);
  assert.equal(github.status, 404);
  assert.equal(mock.mock.callCount(), 1);
});

test("Google admission separates link, automatic registration, pending and refused accounts", async () => {
  const { admission, googleLimit } = await load("apps/api/src/auth/google-protocol.ts");
  const user = { tenantId: "team", status: "ACTIVE" };
  assert.equal(admission("team", [], false), "register");
  assert.equal(admission("team", [], true), "pending");
  assert.equal(admission("team", [user], true), "link");
  assert.equal(admission("team", [user, user], false), "conflict");
  assert.equal(admission("another", [user], false), "conflict");
  for (const status of ["SUSPENDED", "REVOKED", "INVITED"]) {
    assert.equal(admission("team", [{ ...user, status }], false), "denied");
  }
  assert.equal(googleLimit.max, 120);
  assert.equal(googleLimit.timeWindow, 60000);
});

test("Google BFF redacts conflicts, upstream details and provider errors", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { error: "private-detail" },
      {
        status: 409,
        headers: { location: "https://other.invalid", "set-cookie": "sample=x" },
      },
    ),
  );
  const outcome = await finish();
  assert.equal(outcome.headers.get("location"), "/?authError=OAUTH_ACCOUNT_CONFLICT");
  assert.doesNotMatch(
    JSON.stringify([...outcome.headers]) + (await outcome.text()),
    /private-detail|sample=x|other.invalid/,
  );
});
