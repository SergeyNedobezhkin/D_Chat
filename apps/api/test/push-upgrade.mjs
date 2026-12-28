import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { prepareUpgrade, seed, snapshot } from "./upgrade-fixture.mjs";

test("populated 24 -> 25 preserves existing notifications, sessions, outbox and flags", async (t) => {
  const { db, names, copy, deploy } = await prepareUpgrade(t, 24);
  await deploy(24);
  const { tenant, owner } = await seed(db, randomUUID());
  const tenantId = tenant.id,
    userId = owner.id;
  const chat = await db.chat.findFirstOrThrow({ where: { tenantId } });
  await db.globalNotificationPreference.create({
    data: { tenantId, userId, showPreviews: true },
  });
  await db.conversationNotificationPreference.create({
    data: { tenantId, userId, chatId: chat.id, mode: "mentions" },
  });
  await db.tenantFeatureFlag.create({
    data: {
      tenantId,
      key: "external_guests",
      enabled: false,
      updatedBy: userId,
    },
  });
  await db.outboxEvent.create({
    data: {
      tenantId,
      id: randomUUID(),
      aggregateType: "chat",
      aggregateId: chat.id,
      eventType: "fixture",
      payload: {},
    },
  });
  const state = async () => ({
    ...(await snapshot(db)),
    global: await db.globalNotificationPreference.findMany(),
    local: await db.conversationNotificationPreference.findMany(),
    flags: await db.tenantFeatureFlag.findMany(),
    outbox: await db.outboxEvent.findMany(),
  });
  const before = await state();
  assert.equal(names.length, 25);
  copy(names[24]);
  await deploy(25);
  await deploy(25);
  assert.deepEqual(await state(), before);
  for (const model of [db.pushSubscription, db.pushIntent, db.pushDelivery])
    assert.equal(await model.count(), 0);
});
