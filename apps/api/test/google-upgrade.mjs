import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { AuthService } from "../dist/auth/auth.service.js";

const hash = () => randomBytes(32).toString("hex");
import { prepareUpgrade, seed, snapshot } from "./upgrade-fixture.mjs";

async function checkConstraints(db, tenantId, ownerId) {
  const foreign = await db.tenant.create({ data: { name: "Other", slug: randomUUID() } });
  const user = await db.user.create({ data: {
    tenantId, email: randomUUID() + "@example.test", displayName: "OAuth",
    passwordHash: null, status: "ACTIVE",
  } });
  const identity = { tenantId, userId: user.id, provider: "google", subject: randomUUID(), activatedAt: new Date() };
  await db.authIdentity.create({ data: identity });
  const add = (changes) => db.authIdentity.create({ data: { ...identity, ...changes } });
  await assert.rejects(add({ userId: ownerId }), { code: "P2002" });
  await assert.rejects(add({ subject: randomUUID() }), { code: "P2002" });
  await assert.rejects(add({ tenantId: foreign.id, subject: randomUUID() }), { code: "P2003" });

  const flow = {
    tenantId, stateHash: hash(), provider: "google", bindingHash: hash(), nonceHash: hash(),
    verifier: hash(), callback: "https://example.test/callback", returnTo: "/chat",
    expiresAt: new Date(Date.now() + 60000),
  };
  await db.oAuthFlow.create({ data: flow });
  await assert.rejects(db.oAuthFlow.create({ data: { ...flow, tenantId: foreign.id } }), { code: "P2002" });
  await assert.rejects(db.oAuthFlow.create({ data: {
    ...flow, stateHash: hash(), tenantId: randomUUID(),
  } }), { code: "P2003" });
  return user;
}

test("populated Google preview upgrade 19 -> 20", async (t) => {
  const { db, names, copy, deploy } = await prepareUpgrade(t, 19);
  await deploy(19);
  const password = randomUUID();
  const { tenant, owner } = await seed(db, password);
  const before = await snapshot(db);
  copy(names[19]);
  await deploy(20);
  assert.deepEqual(await snapshot(db), before);
  const oauth = await checkConstraints(db, tenant.id, owner.id);
  const auth = new AuthService(db, new JwtService({ secret: hash() }), new ConfigService({
    JWT_ACCESS_TTL_SECONDS: 60, REFRESH_TOKEN_TTL_DAYS: 1, JWT_ISSUER: "test", JWT_AUDIENCE: "test",
  }));
  const login = (email) => auth.login({ email, password, organizationSlug: tenant.slug });
  const session = await login(owner.email);
  assert.equal(session.user.id, owner.id);
  assert.equal(session.user.tenantId, tenant.id);
  assert.deepEqual(session.user.roles, owner.roles);
  await assert.rejects(login(oauth.email), (error) => error.getStatus() === 401 &&
    error.message === "Invalid credentials");
  assert.equal(await db.refreshToken.count({ where: { userId: oauth.id } }), 0);
});
