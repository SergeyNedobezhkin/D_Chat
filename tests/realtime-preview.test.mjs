import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import ts from "typescript";
const source = async (name) =>
  readFile(new URL("../app/" + name + ".ts", import.meta.url), "utf8");
const mod = (code) =>
  "data:text/javascript;base64," +
  Buffer.from(
    ts.transpileModule(code, {
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
  ).toString("base64");
const lib = mod(await source("realtime-state"));
const { mergeHistory, recover, notice, delay } = await import(lib);

test("out of order confirmation, same timestamp, optimistic forward and duplicate", () => {
  const clientMessageId = randomUUID(),
    createdAt = "2026-01-03T00:00:00.000Z";
  const one = { id: "a", createdAt, own: true, clientMessageId },
    other = { id: "b", createdAt, own: false, clientMessageId };
  const pending = { id: "local-forward-" + clientMessageId };
  assert.deepEqual(mergeHistory([pending], [other]), [other, pending]);
  assert.deepEqual(mergeHistory([pending, other], [one, one]), [one, other]);
});
test("resume walks backwards through more than 30 missed and refuses incomplete gaps", async () => {
  const rows = Array.from({ length: 92 }, (_, i) => ({ id: String(i) }));
  const page = async (c) => {
    let end = Number(c ?? 92);
    return {
      messages: rows.slice(Math.max(0, end - 30), end),
      cursor: end > 30 ? String(end - 30) : null,
    };
  };
  assert.deepEqual((await recover(page, "0")).messages, rows);
  await assert.rejects(
    recover(async () => ({ messages: [rows[10]], cursor: "same" }), "0"),
  );
  for (let i = 0; i < 60; i++) assert.ok(delay(i) >= 500 && delay(i) <= 30000);
});
test("only authorized matching event envelopes trigger HTTP sync", () => {
  const tenantId = randomUUID(),
    chatId = randomUUID(),
    ids = new Set([chatId]);
  const read = {
    tenantId,
    chatId,
    messageId: randomUUID(),
    userId: randomUUID(),
    readAt: new Date().toISOString(),
  };
  assert.equal(notice(read, tenantId, ids, "read"), chatId);
  for (const bad of [
    { ...read, tenantId: randomUUID() },
    { ...read, chatId: randomUUID() },
    { ...read, messageId: "" },
    { ...read, readAt: 1 },
    null,
  ])
    assert.equal(notice(bad, tenantId, ids, "read"), null);
  assert.equal(
    notice({ message: { tenantId, chatId } }, tenantId, ids, "created"),
    null,
  );
});

test("overflow remains incomplete until the next bounded historical traversal", async () => {
  const rows = Array.from({ length: 253 }, (_, i) => ({ id: String(i) }));
  const fetch = async (c) => {
    const end = Number(c ?? 253);
    return {
      messages: rows.slice(Math.max(0, end - 30), end),
      cursor: end > 30 ? String(end - 30) : null,
    };
  };
  const first = await recover(fetch, "0");
  assert.equal(first.complete, false);
  assert.equal(first.messages.length, 240);
  const second = await recover(fetch, "0", first.cursor);
  assert.equal(second.complete, true);
  assert.deepEqual([...second.messages, ...first.messages], rows);
});
test("created event routing rejects foreign, incomplete and malformed fields", () => {
  const tenantId = randomUUID(),
    chatId = randomUUID(),
    ids = new Set([chatId]);
  const message = {
    tenantId,
    chatId,
    id: randomUUID(),
    senderId: randomUUID(),
    clientMessageId: randomUUID(),
    kind: "TEXT",
    text: "sample",
    metadata: {},
    createdAt: new Date().toISOString(),
    reactions: [],
    replyToMessageId: null,
    forwardedFromMessageId: null,
    editedAt: null,
    deletedAt: null,
  };
  assert.equal(notice({ message }, tenantId, ids, "created"), chatId);
  for (const bad of [
    { id: 1 },
    { kind: "call" },
    { metadata: null },
    { senderId: "bad" },
    { chatId: randomUUID() },
    { tenantId: randomUUID() },
  ])
    assert.equal(
      notice({ message: { ...message, ...bad } }, tenantId, ids, "created"),
      null,
    );
});

test("timeout, bursts, offline and disposal bound requests without a late callback", async (t) => {
  const original = new Map(),
    events = new EventTarget();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [key, value] of Object.entries({
    window: Object.assign(events, {
      WebSocket: class {},
      setTimeout,
      clearTimeout,
    }),
    document: new EventTarget(),
    navigator: { onLine: true },
  })) {
    original.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true });
  }
  t.after(() => {
    for (const [key, d] of original) {
      if (d) Object.defineProperty(globalThis, key, d);
      else delete globalThis[key];
    }
  });
  const code = (await source("realtime-client"))
    .replace('"./realtime-state"', JSON.stringify(lib))
    .replace(
      '"../packages/contracts/src/realtime"',
      JSON.stringify(
        mod(
          await readFile(
            new URL("../packages/contracts/src/realtime.ts", import.meta.url),
            "utf8",
          ),
        ),
      ),
    );
  const { startRealtime } = await import(mod(code));
  const issued = [],
    states = [];
  let checks = 0;
  const client = startRealtime(
    {
      realtimeTicket: (signal) =>
        new Promise((resolve) => issued.push({ signal, resolve })),
    },
    "viewer",
    (s) => states.push(s),
    () => [],
    async () => {
      checks++;
      return true;
    },
  );
  for (let i = 0; i < 20; i++) events.dispatchEvent(new Event("focus"));
  assert.equal(issued.length, 1);
  t.mock.timers.tick(8501);
  assert.equal(issued[0].signal.aborted, true);
  assert.equal(states.at(-1), "reconnecting");
  navigator.onLine = false;
  events.dispatchEvent(new Event("offline"));
  assert.equal(states.at(-1), "offline");
  navigator.onLine = true;
  events.dispatchEvent(new Event("online"));
  assert.equal(issued.length, 2);
  client.dispose();
  assert.equal(issued[1].signal.aborted, true);
  const last = states.length,
    previous = checks;
  for (const x of issued) x.resolve(new Response(null, { status: 503 }));
  await Promise.resolve();
  events.dispatchEvent(new Event("focus"));
  t.mock.timers.tick(90000);
  assert.deepEqual([issued.length, states.length, checks], [2, last, previous]);
});

const { ReadProgress } = await import(lib);
const stamp = (n) => new Date(1700000000000 + n).toISOString();
const summary = (n) => ({
  id: "chat",
  latestId: String(100 - n),
  latestAt: stamp(n),
  unread: 1,
});

test("deferred list cannot undo a confirmed read; a new head can be unread", async () => {
  const reads = new ReadProgress();
  const list = Promise.withResolvers(),
    ack = Promise.withResolvers();
  const revision = reads.version;
  const applied = list.promise.then((row) => reads.project(row, revision));
  const confirmed = ack.promise.then((at) => reads.confirm("chat", at));
  ack.resolve(stamp(2));
  assert.equal(await confirmed, true);
  list.resolve(summary(2));
  assert.equal((await applied).unread, 0);
  assert.equal(reads.project(summary(1), reads.version).unread, 0);
  assert.equal(
    reads.project({ ...summary(2), latestId: "z" }, reads.version).unread,
    0,
  );
  // A stale aggregate can include both covered and new rows. Refetch it.
  assert.equal(reads.project({ ...summary(3), unread: 2 }, revision), null);
  assert.deepEqual(reads.project(summary(3), reads.version), summary(3));
});

test("newer tab read wins over deferred history, older HTTP read and repeated events", async () => {
  const reads = new ReadProgress(),
    history = Promise.withResolvers(),
    ack = Promise.withResolvers();
  const shouldMark = history.promise.then(
    (row) => !reads.covers("chat", row.createdAt),
  );
  const older = ack.promise.then((at) => reads.confirm("chat", at));
  assert.ok(reads.confirm("chat", stamp(5)));
  const revision = reads.version;
  history.resolve({ id: "99", createdAt: stamp(1) });
  ack.resolve(stamp(3));
  assert.equal(await shouldMark, false);
  assert.equal(await older, false);
  assert.equal(reads.confirm("chat", stamp(5)), false);
  assert.equal(reads.confirm("chat", stamp(2)), false);
  assert.equal(reads.version, revision);
  assert.equal(reads.covers("chat", stamp(6)), false);
  assert.equal(reads.covers("other", stamp(1)), false);
  assert.equal(reads.project(summary(5), revision).unread, 0);
});

test("unknown event target invalidates only in-flight summaries of its own chat", () => {
  const reads = new ReadProgress(),
    before = reads.version;
  reads.invalidate("chat");
  assert.equal(reads.project(summary(4), before), null);
  assert.equal(reads.project({ ...summary(4), id: "other" }, before).unread, 1);
  assert.equal(reads.project(summary(4), reads.version).unread, 1);
  assert.equal(reads.covers("chat", stamp(4)), false);
});
