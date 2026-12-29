import { io } from "socket.io-client";
import Redis from "ioredis";
import { createHmac } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID as uuid, createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";
assert.equal(
  process.env.DCHAT_AUTH_SECRET,
  "integration-only-secret-for-disposable-services",
);
const db = new PrismaClient();
const base =
  process.env.DCHAT_TEST_API_BASE_URL ?? "http://127.0.0.1:3001/api/v1";

const tenantId = uuid(),
  foreign = uuid(),
  password = uuid(),
  origin = "http://localhost:13300";
let ip = 1;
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
  const data = res.status === 204 ? {} : await res.json();

  assert.ok(
    [status].flat().includes(res.status),
    method + " " + url + " " + res.status + " " + (data.code ?? ""),
  );
  return data;
}

const redis = new Redis(process.env.REDIS_URL);
const sockets = new Set();
function wait(s, name) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Missing " + name)), 5000);
    s.once(name, (x) => {
      clearTimeout(timer);
      resolve(x);
    });
  });
}
async function issue(a, status = 201, valid = true) {
  const authorization = "Bearer " + a.token;
  const proof = createHmac("sha256", process.env.DCHAT_AUTH_SECRET)
    .update("realtime-v1|" + origin + "|" + authorization)
    .digest("hex");
  const res = await fetch(base + "/realtime/ticket", {
    method: "POST",
    headers: {
      authorization,
      "x-dchat-origin": origin,
      "x-dchat-proof": valid ? proof : "bad",
    },
  });
  assert.equal(res.status, status);
  assert.match(res.headers.get("cache-control"), /no-store/);
  if (status !== 201) return;
  const data = await res.json();
  assert.deepEqual(Object.keys(data), ["ticket"]);
  return { ticket: data.ticket, userId: a.id, tenantId: a.tenantId };
}
async function open(auth, trusted = false) {
  const s = io(new URL(base).origin + "/chat", {
    auth,
    forceNew: true,
    reconnection: false,
    transports: ["websocket"],
    extraHeaders: trusted ? {} : { Origin: origin },
  });
  sockets.add(s);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("No gateway verdict")), 5000);
    const end = (value) => {
      clearTimeout(timer);
      resolve(value);
    };
    s.once("connection:ready", (ready) => {
      if (auth.userId && ready.userId !== auth.userId)
        return reject(Error("wrong viewer"));
      end(s);
    });
    s.once("server:error", () => end(null));
    s.once("connect_error", () => {
      clearTimeout(timer);
      reject(Error("Transport failed"));
    });
  });
}
const key = (a) =>
  "rt:v1:" + createHash("sha256").update(a.ticket).digest("hex");
test("realtime isolated Redis and PostgreSQL", async (t) => {
  t.after(async () => {
    for (const s of sockets) s.disconnect();
    redis.disconnect();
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
    return { tenantId: id, id: user.id, token: result.tokens.accessToken };
  };
  const sender = await actor(),
    reader = await actor(),
    alien = await actor(foreign),
    guest = await actor(tenantId, "CUSTOMER");
  const userId = reader.id,
    subject = { tenantId, userId };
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

  const join = async (s, id = chatId) =>
    (await s.timeout(4000).emitWithAck("chat:join", { chatId: id })).ok;
  const connect = async (a = reader) => {
    const s = await open(await issue(a));
    assert.ok(s);
    assert.equal(await join(s), true);
    return s;
  };
  const member = { ...subject, chatId };
  const snapshot = async () => [
    await db.user.count({ where: { tenantId } }),
    await db.chatMember.count({ where: { tenantId } }),
    await db.refreshToken.count({ where: { tenantId } }),
    await db.message.count({ where: { tenantId } }),
    await db.auditLog.count({ where: { tenantId } }),
  ];
  await t.test(
    "BFF proof, TTL, parallel consume, expiry, replay and trusted JWT",
    async () => {
      const before = await snapshot();
      await issue(reader, 403, false);
      const auth = await issue(reader);
      const ttl = await redis.ttl(key(auth));
      assert.ok(ttl > 0 && ttl <= 20);
      assert.ok(!(await redis.get(key(auth))).includes(auth.ticket));
      const pair = await Promise.all([open(auth), open(auth)]);
      assert.equal(pair.filter(Boolean).length, 1);
      pair.find(Boolean).disconnect();
      assert.equal(await redis.exists(key(auth)), 0);
      assert.equal(await open(auth), null);
      const stale = await issue(reader);
      await redis.pexpire(key(stale), 0);
      assert.equal(await open(stale), null);
      assert.equal(
        await open({ ...(await issue(reader)), tenantId: foreign }),
        null,
      );
      assert.equal(
        await open({ ...(await issue(reader)), userId: sender.id }),
        null,
      );
      assert.equal(await open({ token: reader.token }), null);
      (await open({ token: reader.token }, true)).disconnect();
      assert.deepEqual(await snapshot(), before);
    },
  );
  await t.test(
    "customer denial, foreign room and malformed internal guest",
    async () => {
      await issue(guest, 403);
      assert.equal(await open({ token: guest.token }, true), null);
      const remote = await open(await issue(alien));
      assert.equal(await join(remote), false);
      remote.disconnect();
      await db.chatMember.updateMany({
        where: member,
        data: { role: "GUEST" },
      });
      const malformed = await open(await issue(reader));
      assert.equal(await join(malformed), false);
      malformed.disconnect();
      await db.chatMember.updateMany({
        where: member,
        data: { role: "MEMBER" },
      });
    },
  );
  await t.test(
    "two clients, HTTP read and message, stale session and disabled principals",
    async () => {
      const s = await connect(),
        w = await connect(sender);
      const next = wait(s, "message:created");
      const msg = await send();
      assert.equal((await next).message.id, msg.id);
      const read = wait(w, "message:read");
      await api(
        "/chats/" + chatId + "/read",
        reader,
        { messageId: msg.id },
        204,
      );
      assert.equal((await read).messageId, msg.id);
      for (const [table, id] of [
        [db.user, userId],
        [db.tenant, tenantId],
      ]) {
        const ticket = await issue(reader);
        await table.update({ where: { id }, data: { status: "SUSPENDED" } });
        assert.equal(await open(ticket), null);
        await table.update({ where: { id }, data: { status: "ACTIVE" } });
      }
      const revoked = await issue(reader);
      const lost = wait(s, "disconnect");
      let received = false;
      s.on("message:created", () => (received = true));
      await db.refreshToken.updateMany({
        where: subject,
        data: { revokedAt: new Date() },
      });
      await send();
      await lost;
      assert.equal(received, false);
      assert.equal(await open(revoked), null);
      w.disconnect();
    },
  );
  await t.test(
    "removal holds row while a broadcast queues and commits before release",
    async () => {
      const a = await actor();
      const m = { tenantId, chatId, userId: a.id };
      await db.chatMember.create({ data: m });
      const socket = await connect(a);
      let received = 0;
      socket
        .on("message:created", () => received++)
        .on("message:read", () => received++);
      const lost = wait(socket, "disconnect");
      const before = await db.message.count({ where: { chatId } });
      await db.$transaction(async (tx) => {
        await tx.chatMember.deleteMany({ where: m });
        await send();
        for (let i = 0; i < 80; i++) {
          const rows =
            await tx.$queryRaw`SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%FOR SHARE OF t,u,r,c,m%'`;
          if (rows.length) return;
          await pause(25);
        }
        assert.fail("no authorization lock wait");
      });
      await lost;
      await send();
      assert.equal(received, 0);
      assert.equal(await db.message.count({ where: { chatId } }), before + 2);
      assert.equal(await db.chatMember.count({ where: m }), 0);
      await api("/chats/" + chatId + "/messages", a, undefined, 403);
    },
  );
  await t.test(
    "chat deletion, tenant suspension and stale access block even queued events",
    async () => {
      const { ChatGateway } = await import("../dist/realtime/chat.gateway.js");
      const room = (
        await api(
          "/chats",
          sender,
          {
            type: "GROUP",
            title: "Ephemeral",
            memberIds: [],
            clientNonce: uuid(),
          },
          201,
        )
      ).chat;
      const descriptor = JSON.parse(
        Buffer.from(sender.token.split(".")[1], "base64url").toString("utf8"),
      );
      let emitted = 0;
      const binding = {
        tenantId,
        userId: sender.id,
        expiresAtMs: Date.now() + 60000,
        sessionId: descriptor.sid,
        version: descriptor.ver,
      };
      const socket = {
        data: { binding },
        connected: true,
        rooms: new Set(["test"]),
        emit() {
          emitted++;
        },
      };
      const broadcast = () =>
        ChatGateway.prototype.authorizedEmit.call(
          { prisma: db },
          socket,
          "test",
          { tenantId, chatId: room.id, name: "message:read", data: {} },
        );
      await broadcast();
      assert.equal(emitted, 1);
      await db.tenant.update({
        where: { id: tenantId },
        data: { status: "SUSPENDED" },
      });
      await assert.rejects(broadcast(), { status: 401 });
      await db.tenant.update({
        where: { id: tenantId },
        data: { status: "ACTIVE" },
      });
      await db.chat.deleteMany({ where: { id: room.id, tenantId } });
      await assert.rejects(broadcast(), { status: 401 });
      assert.equal(emitted, 1);
    },
  );
  await t.test(
    "recover 35 committed messages and keep cursor isolation after reconnect",
    async () => {
      const ids = [];
      for (let i = 0; i < 35; i++) ids.push((await send()).id);
      const s = await connect(sender);
      const page = await api("/chats/" + chatId + "/messages?limit=30", sender);
      const older = await api(
        "/chats/" +
          chatId +
          "/messages?limit=30&cursor=" +
          encodeURIComponent(page.nextCursor),
        sender,
      );
      assert.deepEqual(
        [...page.items, ...older.items].slice(0, 35).map((m) => m.id),
        ids.reverse(),
      );
      await api(
        "/chats/" + chatId + "/messages?cursor=" + page.items[0].id,
        alien,
        undefined,
        403,
      );
      const token = await issue(sender);
      await db.user.update({
        where: { id: sender.id },
        data: { tokenVersion: { increment: 1 } },
      });
      assert.equal(await open(token), null);
      const lost = wait(s, "disconnect");
      s.emit("chat:join", { chatId });
      await lost;
    },
  );
});
