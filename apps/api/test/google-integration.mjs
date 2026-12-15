import argon2 from "argon2";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID, createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { googleFixture } from "./google-fixture.mjs";

const db = new PrismaClient();
const base = process.env.DCHAT_TEST_API_BASE_URL ?? "http://127.0.0.1:3001/api/v1";
const callback = "http://localhost:13300/api/nest/auth/oauth/google/callback";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const id = randomUUID(),
  foreign = randomUUID();
const profile = (suffix = randomUUID()) => ({
  sub: randomUUID(),
  email: suffix + "@example.test",
  name: "Тест 🌍",
  email_verified: true,
});
const owner = profile();
const other = profile();
const sentinels = [];
async function call(op, payload, signed = true) {
  const body = JSON.stringify({ callback, ...payload });
  const proof = createHmac("sha256", process.env.DCHAT_AUTH_SECRET)
    .update("google:" + op + ":" + body)
    .digest("hex");
  const res = await fetch(base + "/auth/oauth/google/" + op, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "x-dchat-proof": signed ? proof : "bad" },
  });
  return { status: res.status, data: await res.json(), cache: res.headers.get("cache-control") };
}
async function start(person, mode, returnTo = "/chat") {
  const result = await call("start", { organizationSlug: id, returnTo });
  assert.equal(result.status, 200);
  assert.match(result.cache, /no-store/);
  const { state, binding, authorization } = result.data;
  const q = new URL(authorization).searchParams;
  const code = await googleFixture({
    profile: person,
    nonce: q.get("nonce"),
    challenge: q.get("code_challenge"),
    mode,
  });
  sentinels.push(state, binding, code, q.get("nonce"));
  return { code, state, binding };
}
const finish = (data) => call("callback", data);
async function denied(data, status = 403) {
  const result = await finish(data);
  assert.equal(result.status, status);
  assert.match(result.cache, /no-store/);
  assert.ok(!result.data.tokens);
}
after(async () => {
  try {
    await googleFixture({ policy: "automatic", enabled: true });
    await db.tenant.deleteMany({ where: { id: { in: [id, foreign] } } });
  } finally {
    await db.$disconnect();
  }
});

test("Google preview with PostgreSQL", async (t) => {
  for (const [tenant, person] of [
    [id, owner],
    [foreign, other],
  ]) {
    await db.tenant.create({
      data: {
        id: tenant,
        slug: tenant,
        name: "Google test",
        users: {
          create: {
            email: person.email,
            displayName: "Local",
            passwordHash: await argon2.hash(randomUUID()),
            roles: ["OWNER"],
            status: "ACTIVE",
          },
        },
      },
    });
  }
  await t.test("availability requires valid configuration and BFF proof", async () => {
    assert.equal((await call("availability", {}, false)).status, 403);
    await googleFixture({ enabled: false });
    assert.equal((await call("availability", {})).data.available, false);
    assert.equal((await call("start", { organizationSlug: id })).status, 503);
    await googleFixture({ enabled: true });
    assert.equal((await call("availability", {})).data.available, true);
    assert.equal((await call("start", { callback: "https://other.invalid" })).status, 503);
  });
  const first = profile();
  await t.test("atomic consume, login, tenant constraint and null-password guard", async () => {
    const flow = await start(first);
    const row = await db.oAuthFlow.findUniqueOrThrow({ where: { stateHash: hash(flow.state) } });
    assert.ok(!sentinels.some((s) => JSON.stringify(row).includes(s)));
    const replies = await Promise.all([finish(flow), finish(flow)]);
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 403]);
    await denied(flow);
    const user = await db.user.findFirstOrThrow({ where: { tenantId: id, email: first.email } });
    assert.equal(user.passwordHash, null);
    assert.equal(user.status, "ACTIVE");
    assert.equal(await db.refreshToken.count({ where: { userId: user.id } }), 1);
    const res = await fetch(base + "/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.111" },
      body: JSON.stringify({
        organizationSlug: id,
        email: first.email,
        password: "not-a-real-password",
      }),
    });
    assert.equal(res.status, 401);
    await assert.rejects(
      db.authIdentity.create({
        data: { tenantId: foreign, userId: user.id, provider: "google", subject: randomUUID() },
      }),
      { code: "P2003" },
    );
    const again = await finish(
      await start({ ...first, name: "Changed", email: randomUUID() + "@example.test" }),
    );
    assert.equal(again.status, 200);
    assert.deepEqual(await db.user.findUnique({ where: { id: user.id } }), user);
  });
  await t.test("concurrent same-tenant linking preserves local credentials and roles", async () => {
    const original = await db.user.findFirstOrThrow({ where: { tenantId: id, email: owner.email } });
    const flows = await Promise.all([start(owner), start(owner)]);
    const results = await Promise.all(flows.map(finish));
    assert.deepEqual(
      results.map((r) => r.status),
      [200, 200],
    );
    assert.deepEqual(await db.user.findUnique({ where: { id: original.id } }), original);
    assert.equal(await db.authIdentity.count({ where: { userId: original.id } }), 1);
    assert.equal(
      await db.auditLog.count({ where: { tenantId: id, action: "auth.oauth.google.link" } }),
      1,
    );
    await denied(await start({ ...owner, sub: randomUUID() }), 409);
  });
  await t.test("required policy remains pending until explicit activation", async () => {
    const person = profile();
    await googleFixture({ policy: "required" });
    try {
      for (let i = 0; i < 2; i++) {
        const { data } = await finish(await start(person));
        assert.equal(data.pending, true);
        assert.equal(data.tokens, undefined);
      }
      const user = await db.user.findFirstOrThrow({ where: { tenantId: id, email: person.email } });
      assert.equal(user.status, "INVITED");
      assert.equal(await db.refreshToken.count({ where: { userId: user.id } }), 0);
      await db.user.update({ where: { id: user.id }, data: { status: "ACTIVE" } });
      assert.equal((await finish(await start(person))).status, 200);
      assert.equal(
        await db.auditLog.count({
          where: { actorId: user.id, action: "auth.oauth.google.access_activated" },
        }),
        1,
      );
    } finally {
      await googleFixture({ policy: "automatic" });
    }
  });
  await t.test("wrong provider and cross-tenant subject cannot be used", async () => {
    const flow = await start(profile());
    await db.oAuthFlow.update({ where: { stateHash: hash(flow.state) }, data: { provider: "other" } });
    await denied(flow);
    const second = await call("start", { organizationSlug: foreign });
    assert.equal(second.status, 200);
    const { state, binding, authorization } = second.data;
    const q = new URL(authorization).searchParams;
    const code = await googleFixture({
      profile: first,
      nonce: q.get("nonce"),
      challenge: q.get("code_challenge"),
    });
    await denied({ state, binding, code }, 409);
    assert.equal(await db.refreshToken.count({ where: { tenantId: foreign } }), 0);
  });
  const count = await db.refreshToken.count({ where: { tenantId: id } });
  for (const mode of [
    "nonce",
    "signature",
    "issuer",
    "audience",
    "expired",
    "subject",
    "timeout",
    "redirect",
    "400",
    "503",
    "malformed",
    "oversized",
    "exchange",
  ]) {
    await t.test("reject provider " + mode, async () => {
      await denied(await start(profile(), mode));
    });
  }
  for (const [name, fields] of Object.entries({
    unverified: { email_verified: false },
    missingSubject: { sub: "" },
    missingEmail: { email: "" },
    foreign: { email: other.email },
  })) {
    await t.test("reject " + name, async () =>
      denied(await start({ ...profile(), ...fields }), name === "foreign" ? 409 : 403),
    );
  }
  await t.test("ambiguous address, disabled user and suspended tenant", async () => {
    const a = profile();
    for (const tenantId of [id, foreign])
      await db.user.create({
        data: { email: a.email, tenantId, displayName: "same", status: "ACTIVE" },
      });
    await denied(await start(a), 409);
    const user = await db.user.findFirstOrThrow({ where: { email: first.email } });
    await db.user.update({ where: { id: user.id }, data: { status: "SUSPENDED" } });
    await denied(await start(first));
    const flow = await start(owner);
    await db.tenant.update({ where: { id }, data: { status: "SUSPENDED" } });
    try {
      await denied(flow);
    } finally {
      await db.tenant.update({ where: { id }, data: { status: "ACTIVE" } });
    }
  });
  await t.test("cookie binding, state, expiry, provider cancellation and invalid code", async () => {
    const flow = await start(profile());
    await denied({ ...flow, binding: "b".repeat(43) });
    await denied({ ...flow, state: "a".repeat(43) });
    await denied({ ...flow, state: undefined });
    await db.oAuthFlow.update({
      where: { stateHash: hash(flow.state) },
      data: { expiresAt: new Date(0) },
    });
    await denied(flow);
    for (const code of [null, "", "x".repeat(2049), "bad\ncode"]) {
      const current = await start(profile());
      await denied({ ...current, code });
      await denied(current);
    }
    assert.equal(await db.refreshToken.count({ where: { tenantId: id } }), count);
  });
  await t.test("audits contain provider and request ID only", async () => {
    const audit = await db.auditLog.findMany({
      where: { tenantId: id, action: { startsWith: "auth.oauth.google." } },
    });
    for (const event of [
      "login",
      "link",
      "registered",
      "access_requested",
      "access_activated",
      "denied",
    ]) {
      assert.ok(audit.some((entry) => entry.action.endsWith("." + event)));
    }
    for (const { metadata } of audit) {
      assert.deepEqual(Object.keys(metadata).sort(), ["provider", "requestId"]);
      assert.equal(metadata.provider, "google");
      assert.ok(metadata.requestId);
    }
    assert.ok(!sentinels.some((s) => JSON.stringify(audit).includes(s)));
  });
  await t.test("Google route enforces its bounded request budget", async () => {
    // A separate loopback fixture client gets an independent budget.
    const body = JSON.stringify({ callback });
    const proof = createHmac("sha256", process.env.DCHAT_AUTH_SECRET)
      .update("google:availability:" + body)
      .digest("hex");
    const statuses = [];
    for (let i = 0; i < 121; i++) {
      const res = await fetch(base + "/auth/oauth/google/availability", {
        method: "POST",
        body,
        headers: {
          "content-type": "application/json",
          "x-dchat-proof": proof,
          "x-forwarded-for": "192.0.2.109",
        },
      });
      statuses.push(res.status);
      await res.arrayBuffer();
    }
    assert.ok(statuses.slice(0, 120).every((status) => status === 200));
    assert.equal(statuses.at(-1), 429);
  });
});
