import test from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import {
  parseDevice,
  configuration,
  retryDelay,
  payload,
  eligible,
} from "../apps/api/dist/modules/notifications/push-policy.js";

const key = createECDH("prime256v1");
const p256dh = key.generateKeys().toString("base64url");
const device = {
  endpoint: "https://PUSH.example.org:443/a",
  expirationTime: null,
  keys: { p256dh, auth: randomBytes(16).toString("base64url") },
};
test("device input is strict, canonical and public", () => {
  assert.equal(parseDevice(device).endpoint, "https://push.example.org/a");
  for (const endpoint of [
    "http://push.dev/x",
    "https://127.1/p",
    "https://[::1]/a",
    "https://test.local./q",
    "https://a.internal/p",
    "https://a.test/p",
    "https://x.dev/a#",
    "https://u@x.dev/a",
    "https://x.dev:444/p",
    "https://x.dev/" + "x".repeat(2048),
    "https://printer/admin",
    "https://x.dev/a\nb",
  ]) {
    assert.throws(() => parseDevice({ ...device, endpoint }));
  }
  for (const patch of [
    { extra: 1 },
    { expirationTime: undefined },
    { expirationTime: 0 },
    { keys: { ...device.keys, foo: 1 } },
    { keys: { ...device.keys, p256dh: "B" + "A".repeat(86) } },
    { keys: { ...device.keys, auth: "A".repeat(21) + "B" } },
  ]) {
    assert.throws(() => parseDevice({ ...device, ...patch }));
  }
});
test("configuration checks matching keys, returns no private material", () => {
  const env = {
    DCHAT_VAPID_PUBLIC_KEY: p256dh,
    DCHAT_VAPID_PRIVATE_KEY: Buffer.from(
      key.getPrivateKey("hex").padStart(64, "0"),
      "hex",
    ).toString("base64url"),
    DCHAT_VAPID_SUBJECT: "mailto:dev@example.org",
  };
  assert.deepEqual(configuration(env), { configured: true, publicKey: p256dh });
  for (const bad of [
    {},
    { ...env, DCHAT_VAPID_PRIVATE_KEY: randomBytes(32).toString("base64url") },
  ])
    assert.deepEqual(configuration(bad), {
      configured: false,
      publicKey: null,
    });
});
test("retry-after bounded and backoff includes jitter", () => {
  assert.equal(retryDelay(1, "999999"), 3600000);
  assert.ok(retryDelay(1, new Date(Date.now() + 65000).toUTCString()) >= 63000);
  for (const value of [null, "-1", "bad"]) {
    const delay = retryDelay(3, value);
    assert.ok(delay >= 4000 && delay < 8000);
  }
});
test("privacy and routing default to generic, mentions use current identity", () => {
  const m = {
    id: "m",
    senderId: "sender",
    chatId: "chat",
    text: "@Иван, private",
    createdAt: new Date(),
    chat: { type: "GROUP", scope: "INTERNAL" },
  };
  const u = {
    email: "alice@example.org",
    displayName: "Иван",
    roles: ["EMPLOYEE"],
    status: "ACTIVE",
  };
  assert.equal(eligible(m, u, { role: "MEMBER" }, { mode: "mentions" }), true);
  assert.equal(
    eligible(
      { ...m, text: "@Иванов" },
      u,
      { role: "MEMBER" },
      { mode: "mentions" },
    ),
    false,
  );
  assert.doesNotMatch(JSON.stringify(payload(m, null)), /private/);
  assert.match(payload(m, { showPreviews: true }).body, /private/);
  for (const text of [
    "https://service.internal/private",
    "a@example.org",
    "token=private",
  ])
    assert.equal(
      payload({ ...m, text }, { showPreviews: true }).preview,
      false,
    );
  assert.equal(
    payload(
      { ...m, chat: { type: "CLIENT", scope: "EXTERNAL" } },
      { showPreviews: true },
    ).preview,
    false,
  );
});

import { sendWebPush } from "../apps/api/dist/modules/notifications/web-push.js";

test("provider disposition is status-only and does not consume error responses", async () => {
  const env = {
    DCHAT_VAPID_PUBLIC_KEY: p256dh,
    DCHAT_VAPID_PRIVATE_KEY: Buffer.from(
      key.getPrivateKey("hex").padStart(64, "0"),
      "hex",
    ).toString("base64url"),
    DCHAT_VAPID_SUBJECT: "mailto:dev@example.org",
  };
  for (const status of [
    200, 201, 204, 400, 403, 404, 408, 410, 429, 500, 503,
  ]) {
    let read = false;
    const result = await sendWebPush(device, { kind: "message" }, env, {
      fetchImpl: async (request) => {
        assert.equal(request.redirect, "error");
        return {
          ok: status < 300,
          status,
          headers: new Headers({ "retry-after": "10" }),
          get body() {
            read = true;
            throw Error();
          },
        };
      },
    });
    assert.equal(result.status, status);
    assert.equal(result.expired, [404, 410].includes(status));
    assert.equal(result.retryable, [408, 429, 500, 503].includes(status));
    assert.equal(result.ok, status < 300);
    assert.equal(read, false);
  }
  for (const bad of [
    { ttlSeconds: 1.2 },
    { ttlSeconds: -1 },
    { urgency: "urgent" },
    { timeoutMs: 0 },
  ])
    await assert.rejects(
      sendWebPush(device, { kind: "message" }, env, {
        ...bad,
        fetchImpl: () => assert.fail(),
      }),
      /TTL|Urgency|urgency|timeout/i,
    );
});
