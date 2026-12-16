import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import test from "node:test";
import { prepareUpgrade, seed, snapshot } from "./upgrade-fixture.mjs";

const hash = () => randomBytes(32).toString("hex");

test("populated password recovery upgrade 20 -> 21 preserves local and OAuth data", async t => {
  const { db, names, copy, deploy } = await prepareUpgrade(t, 20);
  await deploy(20);
  const { tenant, owner } = await seed(db, randomUUID());
  await db.user.update({ where: { id: owner.id }, data: { tokenVersion: 7 } });
  const binding = { tenantId: tenant.id, userId: owner.id };
  for (const provider of ["google", "github"]) {
    await db.authIdentity.create({ data: { ...binding, provider, subject: randomUUID(), activatedAt: new Date() } });
  }
  const state = async () => ({ ...await snapshot(db),
    identities: await db.authIdentity.findMany({ orderBy: { provider: "asc" } }) });
  const before = await state();
  copy(names[20]);
  await deploy(21);
  assert.deepEqual(await state(), before);
  assert.equal(await db.passwordRecovery.count(), 0);
  const row = { ...binding, purpose: "password-reset", credential: hash(),
    expiresAt: new Date(Date.now() + 60000), secretHash: hash() };
  const add = patch => db.passwordRecovery.create({ data: { ...row, ...patch } });
  const other = await db.tenant.create({ data: { slug: randomUUID(), name: "Other" } });
  await assert.rejects(add({ tenantId: other.id }), { code: "P2003" });
  await assert.rejects(add({ purpose: "registration" }), /check constraint/i);
  await add({});
  await assert.rejects(add({ secretHash: hash() }), { code: "P2002" });
  await assert.rejects(add({ userId: before.user.find(u => u.id !== owner.id).id }), { code: "P2002" });
});
