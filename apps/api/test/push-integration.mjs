import test from "node:test";
import assert from "node:assert/strict";
import {
  createHash,
  createECDH,
  randomUUID as uuid,
  randomBytes,
} from "node:crypto";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";
import "./push-mock.mjs";
import { PushWorker } from "../dist/modules/notifications/push-worker.js";

assert.equal(
  process.env.DCHAT_AUTH_SECRET,
  "integration-only-secret-for-disposable-services",
);
const db = new PrismaClient();
const base =
  process.env.DCHAT_TEST_API_BASE_URL ?? "http://127.0.0.1:3001/api/v1";
const path = "/notifications/subscriptions";
const tenantId = uuid(),
  foreign = uuid(),
  password = uuid();
let ip = 1;
function device() {
  const key = createECDH("prime256v1");
  return {
    endpoint: "https://push.example.org/" + uuid(),
    expirationTime: null,
    keys: {
      p256dh: key.generateKeys().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
}
async function api(
  url,
  actor,
  body,
  status = 200,
  method = body ? "POST" : "GET",
) {
  const res = await fetch(base + url, {
    method,
    headers: {
      "x-forwarded-for": "198.18.25." + ip++,
      ...(actor ? { authorization: "Bearer " + actor.token } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (url === path) {
    assert.match(res.headers.get("cache-control") ?? "", /no-store/);
    assert.doesNotMatch(
      JSON.stringify(data),
      /endpoint|p256dh|privateKey|push\.example|tokenHash|stackTrace/i,
    );
  }
  assert.ok(
    [status].flat().includes(res.status),
    method + " " + url + " " + res.status + " " + (data.code ?? ""),
  );
  return data;
}
const post = (user, sub, status = 201) => api(path, user, sub, status);
const remove = (user, { endpoint }) =>
  api(path, user, { endpoint }, 200, "DELETE");
const audit = () =>
  db.auditLog.findMany({
    where: {
      tenantId: { in: [tenantId, foreign] },
      resourceType: "push_subscription",
    },
    orderBy: { id: "asc" },
  });
const snapshot = async () => {
  const rows = await db.pushSubscription.findMany({
    where: { tenantId: { in: [tenantId, foreign] } },
    orderBy: { id: "asc" },
  });
  return createHash("sha256")
    .update(JSON.stringify([await audit(), rows]))
    .digest("hex");
};
const outcomes = new Map(),
  calls = [];
const transport = {
  async post(req) {
    const encrypted = Buffer.from(await req.arrayBuffer());
    const status = outcomes.get(req.url) ?? 201;
    calls.push({
      url: req.url,
      encrypted,
      redirect: req.redirect,
      headers: req.headers,
    });
    if (status === 0) throw Error("simulated network failure");
    return new Response(null, { status, headers: { "retry-after": "1" } });
  },
};
const worker = new PushWorker(db, transport);
const peer = new PushWorker(db, transport);
async function drain() {
  for (let i = 0; i < 100; i++) {
    if (!(await worker.expand())) return;
  }
  assert.fail("Unbounded fan-out");
}
const jobs = (messageId) =>
  db.pushDelivery.findMany({
    where: { tenantId, messageId },
    orderBy: { subscriptionId: "asc" },
  });
const due = (id) =>
  db.pushDelivery.update({ where: { id }, data: { nextAt: new Date(0) } });
async function dispatch() {
  const batch = await Promise.all([worker.claim(), peer.claim()]);
  const rows = batch.flat();
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
  await Promise.all(rows.map((r) => worker.deliver(r)));
  return rows;
}

test("message Web Push with isolated users, devices and workers", async (t) => {
  t.after(async () => {
    try {
      await db.tenant.deleteMany({
        where: { id: { in: [tenantId, foreign] } },
      });
    } finally {
      await db.$disconnect();
    }
  });
  for (const id of [tenantId, foreign])
    await db.tenant.create({ data: { id, slug: id, name: "Push test" } });
  const passwordHash = await argon2.hash(password);
  const actor = async (id = tenantId, role = "EMPLOYEE") => {
    const email = uuid() + "@example.test";
    const user = await db.user.create({
      data: {
        tenantId: id,
        email,
        passwordHash,
        displayName: "Анна",
        status: "ACTIVE",
        roles: [role],
      },
    });
    const result = await api("/auth/login", null, {
      organizationSlug: id,
      email,
      password,
    });
    return { id: user.id, token: result.tokens.accessToken };
  };
  const sender = await actor(),
    reader = await actor(),
    alien = await actor(foreign),
    guest = await actor(tenantId, "CUSTOMER");
  const userId = reader.id,
    first = device(),
    second = device();
  const chat = (
    await api(
      "/chats",
      sender,
      {
        type: "GROUP",
        title: "Push " + uuid(),
        memberIds: [userId],
        clientNonce: uuid(),
      },
      201,
    )
  ).chat;
  const chatId = chat.id;
  const send = async (text = "confidential " + uuid(), id = chatId) =>
    api(
      "/chats/" + id + "/messages",
      sender,
      { clientMessageId: uuid(), text },
      201,
    );
  let primary;

  await t.test(
    "strict metadata, no writes on malformed input, active identities only",
    async () => {
      const initial = await snapshot();
      const config = await api(path, reader);
      assert.equal(config.webPush.configured, true);
      assert.deepEqual(config.subscriptions, []);
      await api(path, null, undefined, 401);
      for (const input of [
        {},
        { ...first, ignored: true },
        { ...first, keys: { ...first.keys, ignored: 1 } },
        { ...first, endpoint: "https://127.0.0.1/p" },
        { ...first, expirationTime: Date.now() - 1 },
        { ...first, keys: { auth: "?" } },
      ])
        await post(reader, input, 400);
      await api(path, reader, first, 400, "DELETE");
      await db.user.update({
        where: { id: userId },
        data: { status: "REVOKED" },
      });
      await post(reader, first, 401);
      await db.user.update({
        where: { id: userId },
        data: { status: "ACTIVE" },
      });
      assert.deepEqual(await snapshot(), initial);
    },
  );
  await t.test(
    "global ownership, safe audit, no duplicate parallel register or delete",
    async () => {
      const writes = await Promise.all(
        Array.from({ length: 5 }, () => post(reader, first)),
      );
      primary = writes[0].subscription.id;
      assert.ok(writes.every((row) => row.subscription.id === primary));
      const updated = {
        ...first,
        keys: device().keys,
        expirationTime: Date.now() + 3600000,
      };
      assert.equal((await post(reader, updated)).subscription.id, primary);
      const list = await api(path, reader);
      assert.deepEqual(Object.keys(list.subscriptions[0]).sort(), [
        "createdAt",
        "expirationTime",
        "id",
        "updatedAt",
      ]);
      assert.equal(
        list.subscriptions[0].expirationTime,
        updated.expirationTime,
      );
      const before = await snapshot();
      for (const other of [sender, alien]) {
        assert.equal(
          (await post(other, first, 409)).code,
          "PUSH_SUBSCRIPTION_ALREADY_REGISTERED",
        );
        assert.deepEqual(await remove(other, first), { removed: false });
        assert.deepEqual((await api(path, other)).subscriptions, []);
      }
      assert.deepEqual(await snapshot(), before);
      assert.equal((await audit()).length, 2);
      for (const log of await audit()) {
        assert.equal(log.actorId, userId);
        assert.equal(log.resourceId, primary);
        assert.deepEqual(Object.keys(log.metadata), ["correlationId"]);
      }
      assert.deepEqual(
        (await Promise.all([remove(reader, first), remove(reader, first)]))
          .map((r) => r.removed)
          .sort(),
        [false, true],
      );
      assert.equal((await audit()).length, 3);
      const raced = device();
      const owners = await Promise.all(
        [reader, alien].map((u) => post(u, raced, [201, 409])),
      );
      assert.equal(owners.filter((r) => r.subscription).length, 1);
      assert.equal(
        owners.filter((r) => r.code === "PUSH_SUBSCRIPTION_ALREADY_REGISTERED")
          .length,
        1,
      );
      await Promise.all([reader, alien].map((u) => remove(u, raced)));
    },
  );
  await t.test("atomic quota including renewal at capacity", async () => {
    const devices = Array.from({ length: 21 }, device);
    const results = await Promise.all(
      devices.map((d) => post(reader, d, [201, 409])),
    );
    assert.equal(
      results.filter((r) => r.code === "PUSH_SUBSCRIPTION_LIMIT").length,
      1,
    );
    assert.equal(
      await db.pushSubscription.count({ where: { tenantId, userId } }),
      20,
    );
    const i = results.findIndex((r) => r.subscription);
    assert.equal(
      (await post(reader, devices[i])).subscription.id,
      results[i].subscription.id,
    );
    for (const sub of devices) await remove(reader, sub);
    primary = (await post(reader, first)).subscription.id;
    await post(sender, device());
    await post(alien, device());
  });
  await t.test(
    "durable intent, duplicate message, sender exclusion, device independence and encryption",
    async () => {
      await post(reader, second);
      const body = { clientMessageId: uuid(), text: "confidential " + uuid() };
      const [a, b] = await Promise.all(
        [1, 2].map(() =>
          api("/chats/" + chatId + "/messages", sender, body, [200, 201]),
        ),
      );
      assert.equal(a.id, b.id);
      assert.equal(
        await db.pushIntent.count({ where: { tenantId, messageId: a.id } }),
        1,
      );
      await Promise.all([drain(), peer.expand()]);
      const pending = await jobs(a.id);
      assert.equal(pending.length, 2);
      assert.ok(
        pending.every((j) => j.userId === userId && j.status === "PENDING"),
      );
      assert.doesNotMatch(
        JSON.stringify(pending),
        /confidential|push\.example|p256dh/,
      );
      outcomes.set(second.endpoint, 410);
      assert.equal((await dispatch()).length, 2);
      assert.equal(calls.length, 2);
      for (const { encrypted, redirect, headers } of calls) {
        assert.equal(redirect, "error");
        assert.equal(headers.get("ttl"), "3600");
        assert.equal(headers.get("urgency"), "normal");
        assert.match(headers.get("authorization"), /^vapid t=/);
        assert.equal(headers.get("content-encoding"), "aes128gcm");
        assert.ok(!encrypted.includes(body.text));
      }
      assert.equal((await jobs(a.id))[0].status, "SENT");
      assert.equal((await api(path, reader)).subscriptions[0].id, primary);
      assert.equal((await api(path, reader)).subscriptions.length, 1);
    },
  );

  async function check(
    allowed,
    change = async () => {},
    restore = async () => {},
    text,
  ) {
    const message = await send(text);
    await drain();
    const count = calls.length;
    try {
      await change(message);
      await dispatch();
      assert.equal(calls.length - count, Number(allowed));
    } finally {
      await restore(message);
    }
  }
  const global = (data) =>
    db.globalNotificationPreference.upsert({
      where: { tenantId_userId: { tenantId, userId } },
      create: { tenantId, userId, ...data },
      update: data,
    });
  const local = (data) =>
    db.conversationNotificationPreference.upsert({
      where: { chatId_userId: { chatId, userId } },
      create: { tenantId, userId, chatId, ...data },
      update: data,
    });
  const reset = () => local({ mode: "all", mutedUntil: null });
  await t.test(
    "post-enqueue rechecks global, mute, mentions, message and recipient state",
    async () => {
      for (const field of ["pushEnabled", "messageNotifications"])
        await check(
          false,
          () => global({ [field]: false }),
          () => global({ [field]: true }),
        );
      for (const until of [null, new Date(Date.now() + 3600000), new Date(0)])
        await check(
          !!until && +until === 0,
          () => local({ mode: "muted", mutedUntil: until }),
          reset,
        );
      await check(false, () => local({ mode: "mentions" }), reset, "@АннаX");
      await check(
        true,
        () => local({ mode: "mentions" }),
        reset,
        "@Анна привет",
      );
      await check(false, (m) =>
        db.message.update({
          where: { id: m.id },
          data: { deletedAt: new Date() },
        }),
      );
      for (const [model, id, status] of [
        [db.user, userId, "SUSPENDED"],
        [db.tenant, tenantId, "SUSPENDED"],
      ]) {
        const set = (status) =>
          model.update({ where: { id }, data: { status } });
        await check(
          false,
          () => set(status),
          () => set("ACTIVE"),
        );
      }
      await check(
        false,
        () => remove(reader, first),
        () => post(reader, first),
      );
      const membership = { tenantId, chatId, userId };
      await check(
        false,
        () => db.chatMember.deleteMany({ where: membership }),
        () => db.chatMember.create({ data: membership }),
      );
    },
  );
  await t.test(
    "stale claim recovered by a different worker, late expired completion fenced",
    async () => {
      const m = await send();
      await drain();
      const [old] = await worker.claim();
      assert.equal((await peer.claim()).length, 0);
      await due(old.id);
      const [fresh] = await peer.claim();
      assert.notEqual(fresh.lease, old.lease);
      const device = await db.pushSubscription.findUniqueOrThrow({
        where: { id: fresh.subscriptionId },
      });
      await worker.finish(
        old,
        { expired: true, status: 410 },
        device.updatedAt,
      );
      await peer.deliver(fresh);
      await worker.finish(
        old,
        { expired: true, status: 410 },
        device.updatedAt,
      );
      const [row] = await jobs(m.id);
      assert.equal(row.status, "SENT");
      assert.equal(row.attempts, 2);
      assert.equal(row.lease, null);
    },
  );
  await t.test(
    "bounded retry, network, terminal and expired outcomes",
    async () => {
      const message = await send();
      await drain();
      for (const [i, status] of [0, 408, 429, 503, 500].entries()) {
        outcomes.set(first.endpoint, status);
        assert.equal((await dispatch()).length, 1);
        const [row] = await jobs(message.id);
        assert.equal(row.attempts, i + 1);
        assert.equal(row.status, i === 4 ? "FAILED" : "PENDING");
        assert.equal(row.code, status ? "HTTP_" + status : "NETWORK");
        if (i < 4) {
          assert.ok(+row.nextAt > Date.now());
          await due(row.id);
        }
      }
      assert.equal((await worker.claim()).length, 0);
      for (const status of [403, 404]) {
        outcomes.set(first.endpoint, status);
        const m = await send();
        await drain();
        await dispatch();
        const rows = await jobs(m.id);
        if (status === 403) assert.equal(rows[0].status, "FAILED");
        else assert.equal(rows.length, 0);
      }
      assert.equal((await api(path, reader)).subscriptions.length, 0);
    },
  );
  await t.test(
    "parallel intent pages resume from a durable cursor and preserve terminal retention",
    async () => {
      const title = "Paged " + uuid();
      const group = await db.chat.create({
        data: { tenantId, createdById: sender.id, title, type: "GROUP" },
      });
      const members = Array.from({ length: 6 }, () => uuid());
      await db.user.createMany({
        data: members.map((id) => ({
          id,
          tenantId,
          email: uuid() + "@example.test",
          displayName: "Page",
          status: "ACTIVE",
        })),
      });
      await db.chatMember.createMany({
        data: [sender.id, ...members].map((userId) => ({
          tenantId,
          chatId: group.id,
          userId,
        })),
      });
      const subscriptions = Array.from({ length: 101 }, (_, i) => {
        const sub = device();
        return {
          id: uuid(),
          userId: members[i % members.length],
          tenantId,
          endpoint: sub.endpoint,
          endpointHash: createHash("sha256").update(sub.endpoint).digest("hex"),
          ...sub.keys,
        };
      });
      await db.pushSubscription.createMany({ data: subscriptions });
      const m = await send(undefined, group.id);
      const where = { tenantId_messageId: { tenantId, messageId: m.id } };
      await worker.expand();
      assert.equal((await jobs(m.id)).length, 100);
      assert.ok((await db.pushIntent.findUniqueOrThrow({ where })).cursor);
      await Promise.all([peer.expand(), worker.expand()]);
      assert.equal((await jobs(m.id)).length, 101);
      await db.pushIntent.update({ where, data: { createdAt: new Date(0) } });
      await worker.tick();
      assert.equal((await jobs(m.id)).length, 101);
      await db.pushDelivery.updateMany({
        where: { tenantId, messageId: m.id },
        data: { status: "SKIPPED", lease: null },
      });
      await worker.tick();
      assert.equal((await jobs(m.id)).length, 0);
      assert.equal(
        await db.message.count({ where: { tenantId, id: m.id } }),
        1,
      );
    },
  );
  await t.test(
    "CUSTOMER receives only CLIENT EXTERNAL as current GUEST",
    async () => {
      const client = (
        await api(
          "/chats",
          sender,
          { type: "CLIENT", title: "Client", clientNonce: uuid() },
          201,
        )
      ).chat;
      await post(guest, device());
      await post(reader, device());
      const key = { tenantId, userId: guest.id };
      for (const id of [chatId, client.id])
        await db.chatMember.create({
          data: { ...key, chatId: id, role: "GUEST" },
        });
      for (const id of [chatId, client.id]) {
        const m = await send(undefined, id);
        await drain();
        await dispatch();
        const rows = await jobs(m.id);
        assert.equal(
          rows.find((r) => r.userId === guest.id).status,
          id === chatId ? "SKIPPED" : "SENT",
        );
        if (id === chatId)
          assert.equal(rows.find((r) => r.userId === reader.id).status, "SENT");
      }
    },
  );
});
