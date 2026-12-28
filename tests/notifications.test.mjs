import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const encoder = new TextEncoder();

// Test-only fixed P-256 material. These keys are not used by any deployment.
const RECIPIENT_PUBLIC =
  "BBq4FGmF0Mem2CUgOrUGNVt8vBLiLchTZMqg74ibiJ1hwkZIzUcvZq4lGE6l8cKejWuVZWQMrX6tZzJPvVbk664";
const RECIPIENT_PRIVATE =
  "xQ4Oemg-sGQfQItxjaOuw9-Q54qJiTTV0SfDsaFncV0";
const AUTH_SECRET = "AQIDBAUGBwgJCgsMDQ4PEA";
const VAPID_PUBLIC =
  "BAgo31Fw-tGVgUn1RpavkPr_c4W6N_Yqo6xYZgz7mGZH4r8sau0hqbWhzlIFCK_kLkYIucThJfJ__m9QIXiAGxQ";
const VAPID_PRIVATE =
  "drmcNR0ru5jSiOR7ZJL82R_i_bABp2ZJvaVbUdEyO1A";

async function loadWebPushModule() {
  const source = await readFile(
    new URL("apps/api/src/modules/notifications/web-push.ts", root),
    "utf8",
  );
  const javascript = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: "web-push.ts",
    reportDiagnostics: true,
  });
  assert.deepEqual(
    javascript.diagnostics?.filter(
      (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
    ),
    [],
  );
  return import(
    `data:text/javascript;base64,${Buffer.from(javascript.outputText).toString("base64")}`
  );
}

test("Web Push performs an RFC 8291 aes128gcm round trip and emits a valid raw ES256 VAPID JWT", async () => {
  const { sendWebPush } = await loadWebPushModule();
  const now = 1_800_000_000_000;
  let capturedRequest;

  const result = await sendWebPush(
    {
      endpoint: "https://push.example.com/v1/test-subscription",
      expirationTime: null,
      keys: { p256dh: RECIPIENT_PUBLIC, auth: AUTH_SECRET },
    },
    {
      kind: "message",
      preview: true,
      title: "Анна",
      body: "Проверка шифрования",
      url: "/?conversation=conv_test",
      tag: "dchat-conversation-conv_test",
      timestamp: now,
      silent: false,
    },
    {
      DCHAT_VAPID_PUBLIC_KEY: VAPID_PUBLIC,
      DCHAT_VAPID_PRIVATE_KEY: VAPID_PRIVATE,
      DCHAT_VAPID_SUBJECT: "mailto:push-tests@example.com",
    },
    {
      now,
      fetchImpl: async (request) => {
        capturedRequest = request;
        return new Response(null, { status: 201 });
      },
    },
  );

  assert.deepEqual(result, {
    ok: true,
    status: 201,
    expired: false,
    retryable: false,
    retryAfter: null,
  });
  assert.ok(capturedRequest instanceof Request);
  assert.equal(capturedRequest.redirect, "error");
  assert.equal(capturedRequest.signal.aborted, false);
  assert.equal(capturedRequest.headers.get("content-encoding"), "aes128gcm");
  assert.equal(capturedRequest.headers.get("ttl"), "3600");

  const encrypted = new Uint8Array(await capturedRequest.arrayBuffer());
  assert.equal(new DataView(encrypted.buffer).getUint32(16, false), 4096);
  const senderPublicLength = encrypted[20];
  assert.equal(senderPublicLength, 65);
  const salt = encrypted.slice(0, 16);
  const senderPublic = encrypted.slice(21, 21 + senderPublicLength);
  const ciphertext = encrypted.slice(21 + senderPublicLength);

  const recipientPublic = decodeBase64Url(RECIPIENT_PUBLIC);
  const recipientPrivate = await crypto.subtle.importKey(
    "jwk",
    privateJwk(RECIPIENT_PUBLIC, RECIPIENT_PRIVATE, ["deriveBits"]),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const senderKey = await crypto.subtle.importKey(
    "raw",
    senderPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: senderKey },
      recipientPrivate,
      256,
    ),
  );
  const inputKeyMaterial = await hkdf(
    sharedSecret,
    decodeBase64Url(AUTH_SECRET),
    concatBytes(
      encoder.encode("WebPush: info\0"),
      recipientPublic,
      senderPublic,
    ),
    32,
  );
  const contentEncryptionKey = await hkdf(
    inputKeyMaterial,
    salt,
    encoder.encode("Content-Encoding: aes128gcm\0"),
    16,
  );
  const nonce = await hkdf(
    inputKeyMaterial,
    salt,
    encoder.encode("Content-Encoding: nonce\0"),
    12,
  );
  const aesKey = await crypto.subtle.importKey(
    "raw",
    contentEncryptionKey,
    "AES-GCM",
    false,
    ["decrypt"],
  );
  const recordPlaintext = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce, tagLength: 128 },
      aesKey,
      ciphertext,
    ),
  );
  assert.equal(recordPlaintext.at(-1), 0x02);
  const payload = JSON.parse(
    new TextDecoder().decode(recordPlaintext.subarray(0, -1)),
  );
  assert.equal(payload.type, "message");
  assert.equal(payload.preview, true);
  assert.equal(payload.title, "Анна");
  assert.equal(payload.body, "Проверка шифрования");
  assert.equal(payload.url, "/?conversation=conv_test");

  const authorization = capturedRequest.headers.get("authorization");
  const authorizationMatch = /^vapid t=([^,]+), k=(.+)$/u.exec(authorization);
  assert.ok(authorizationMatch);
  assert.equal(authorizationMatch[2], VAPID_PUBLIC);
  const jwt = authorizationMatch[1];
  const [encodedHeader, encodedClaims, encodedSignature] = jwt.split(".");
  const signature = decodeBase64Url(encodedSignature);
  assert.equal(signature.byteLength, 64, "ES256 signature must be raw r || s");
  assert.deepEqual(decodeJson(encodedHeader), { typ: "JWT", alg: "ES256" });
  assert.deepEqual(decodeJson(encodedClaims), {
    aud: "https://push.example.com",
    exp: Math.floor(now / 1000) + 12 * 60 * 60,
    sub: "mailto:push-tests@example.com",
  });
  const vapidVerifyKey = await crypto.subtle.importKey(
    "raw",
    decodeBase64Url(VAPID_PUBLIC),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  assert.equal(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      vapidVerifyKey,
      signature,
      encoder.encode(`${encodedHeader}.${encodedClaims}`),
    ),
    true,
  );
});

test("Web Push delivery fails retryably within its bounded timeout", async () => {
  const { sendWebPush } = await loadWebPushModule();
  const startedAt = Date.now();
  const result = await sendWebPush(
    {
      endpoint: "https://push.example.com/v1/timeout-subscription",
      expirationTime: null,
      keys: { p256dh: RECIPIENT_PUBLIC, auth: AUTH_SECRET },
    },
    { kind: "message", preview: false },
    {
      DCHAT_VAPID_PUBLIC_KEY: VAPID_PUBLIC,
      DCHAT_VAPID_PRIVATE_KEY: VAPID_PRIVATE,
      DCHAT_VAPID_SUBJECT: "mailto:push-tests@example.com",
    },
    {
      timeoutMs: 100,
      fetchImpl: async (request) =>
        new Promise((resolve, reject) => {
          void resolve;
          const rejectOnAbort = () => reject(request.signal.reason);
          if (request.signal.aborted) rejectOnAbort();
          else request.signal.addEventListener("abort", rejectOnAbort, { once: true });
        }),
    },
  );

  assert.equal(result.ok, false);
  assert.equal(result.status, null);
  assert.equal(result.retryable, true);
  assert.ok(Date.now() - startedAt < 2_000);
});

test("privacy-safe payloads omit preview text and reject local push endpoints", async () => {
  const {
    createPrivacySafePushPayload,
    normalizePushEndpoint,
    WebPushValidationError,
  } = await loadWebPushModule();

  const payload = createPrivacySafePushPayload({
    kind: "message",
    preview: false,
    title: "Must not leak",
    body: "Must not leak",
    url: "/api/private",
  });
  assert.equal("title" in payload, false);
  assert.equal("body" in payload, false);
  assert.equal(payload.url, "/");
  assert.throws(
    () => normalizePushEndpoint("https://127.0.0.1/push"),
    (error) =>
      error instanceof WebPushValidationError &&
      error.code === "INVALID_PUSH_ENDPOINT",
  );
});

test("message and call mutations persist their notification outbox rows atomically", async () => {
  const [chat, calls] = await Promise.all([
    readFile(new URL("lib/server/chat.ts", root), "utf8"),
    readFile(new URL("lib/server/calls.ts", root), "utf8"),
  ]);

  assert.match(chat, /notificationOutbox/u);
  const sendMessageStart = chat.indexOf("export async function sendMessage");
  const messageBatch = chat.indexOf("await db.batch([", sendMessageStart);
  const messageEnqueue = chat.indexOf(
    "db.insert(notificationOutbox).values(notificationRows)",
    sendMessageStart,
  );
  assert.ok(messageBatch > sendMessageStart);
  assert.ok(messageEnqueue > messageBatch);
  assert.doesNotMatch(chat, /Message notification enqueue failed/u);
  assert.match(chat, /ne\(members\.userId, viewer\.id\)/u);
  assert.match(chat, /eq\(users\.status, "active"\)/u);

  assert.match(calls, /notificationOutbox/u);
  const startCallStart = calls.indexOf("export async function startCall");
  const callBatch = calls.indexOf("await db.batch([", startCallStart);
  const callEnqueue = calls.indexOf(
    "db.insert(notificationOutbox).values(notificationRow)",
    startCallStart,
  );
  assert.ok(callBatch > startCallStart);
  assert.ok(callEnqueue > callBatch);
  assert.doesNotMatch(calls, /Call notification enqueue failed/u);
  assert.match(calls, /state === "invited"/u);
});

test("notification outbox is recipient-scoped, preference-aware and consumed by the scheduled Worker", async () => {
  const [dispatcher, schema, worker, migration] = await Promise.all([
    readFile(new URL("lib/server/notification-dispatch.ts", root), "utf8"),
    readFile(new URL("db/schema.ts", root), "utf8"),
    readFile(new URL("worker/index.ts", root), "utf8"),
    readFile(new URL("drizzle/0011_curvy_moondragon.sql", root), "utf8"),
  ]);

  assert.match(schema, /export const notificationOutbox/u);
  assert.doesNotMatch(migration, /payload_json|message_body/u);
  assert.match(dispatcher, /event_recipient\.user_id = outbox\.recipient_user_id/u);
  assert.match(dispatcher, /event_recipient\.state = 'invited'/u);
  assert.match(dispatcher, /conversation_preferences\.mode/u);
  assert.match(dispatcher, /show_previews/u);
  assert.match(dispatcher, /sound_enabled/u);
  assert.match(dispatcher, /result\.expired/u);
  assert.match(dispatcher, /row\.attempts >= maxAttempts/u);
  assert.match(
    dispatcher,
    /CASE event_kind WHEN 'call' THEN 0 ELSE 1 END/u,
  );
  assert.match(
    dispatcher,
    /\?source=notification&conversation=/u,
  );
  assert.match(
    worker,
    /dispatchNotificationOutboxBatch\(getD1Binding\(\), env\)/u,
  );
  assert.doesNotMatch(worker, /dispatchNotificationOutboxBatch\(env\.DB/u);
  assert.match(worker, /response\.ok && isNotificationDispatchMutation/u);
  assert.match(worker, /ctx\.waitUntil\(/u);
  assert.match(worker, /\(\?:messages\|calls\)\$/u);
});

test("notification APIs are authenticated, same-origin and never expose subscription secrets", async () => {
  const [subscriptionsRoute, preferencesRoute, conversationRoute, service, client, experience] =
    await Promise.all([
      readFile(
        new URL("app/api/notifications/subscriptions/route.ts", root),
        "utf8",
      ),
      readFile(
        new URL("app/api/notifications/preferences/route.ts", root),
        "utf8",
      ),
      readFile(
        new URL(
          "app/api/conversations/[conversationId]/notification-preferences/route.ts",
          root,
        ),
        "utf8",
      ),
      readFile(new URL("lib/server/notifications.ts", root), "utf8"),
      readFile(new URL("app/notification-client.ts", root), "utf8"),
      readFile(new URL("app/DChatExperience.tsx", root), "utf8"),
    ]);

  for (const route of [subscriptionsRoute, preferencesRoute, conversationRoute]) {
    assert.match(route, /requireViewer\(request\)/u);
  }
  assert.equal(
    subscriptionsRoute.match(/requireSameOriginMutation\(request\)/gu)?.length,
    2,
  );
  assert.equal(
    preferencesRoute.match(/requireSameOriginMutation\(request\)/gu)?.length,
    1,
  );
  assert.equal(
    conversationRoute.match(/requireSameOriginMutation\(request\)/gu)?.length,
    2,
  );
  assert.match(service, /PUSH_SUBSCRIPTION_ALREADY_REGISTERED/u);
  assert.match(
    service,
    /WHERE push_subscriptions\.tenant_id = excluded\.tenant_id[\s\S]*?push_subscriptions\.user_id = excluded\.user_id/u,
  );
  assert.doesNotMatch(
    service.match(/export type PublicPushSubscription = \{[\s\S]*?\};/u)?.[0] ?? "",
    /endpoint|p256dh|authKey/u,
  );
  assert.match(
    client,
    /navigator\.userActivation && !navigator\.userActivation\.isActive/u,
  );
  assert.match(
    client,
    /const resync = \(\) => \{[\s\S]*?\};\s*resync\(\);\s*window\.addEventListener/u,
  );
  assert.equal(
    client.match(/Notification\.requestPermission\(\)/gu)?.length,
    1,
  );
  assert.match(client, /upsertResult === "ownership-conflict"/u);
  assert.match(client, /subscription\.unsubscribe\(\)/u);
  assert.match(
    client,
    /PUSH_SUBSCRIPTION_ALREADY_REGISTERED/u,
  );
  assert.match(client, /export async function detachPushSubscriptionForSignOut/u);
  assert.match(client, /keepalive: true/u);
  assert.match(client, /createClientTimeoutSignal\(1_200\)/u);
  const signOut = experience.indexOf("async function signOut()");
  const detach = experience.indexOf(
    "await detachPushSubscriptionForSignOut()",
    signOut,
  );
  const sitesRedirect = experience.indexOf(
    "window.location.assign(platformSignOutPath)",
    signOut,
  );
  const backend = await readFile(new URL("app/backend.ts", root), "utf8");
  const sessionRevoke = backend.indexOf('edgeFetch("/api/auth/logout"');
  assert.ok(signOut > 0 && detach > signOut);
  assert.match(
    experience,
    /if \(backendAdapter\.kind === "edge"\) \{\s*await detachPushSubscriptionForSignOut\(\);/u,
  );
  assert.ok(detach < sitesRedirect);
  assert.ok(sessionRevoke > 0);
});

test("notification settings expose auto-save feedback on mobile and keyboard focus", async () => {
  const [dialog, styles] = await Promise.all([
    readFile(new URL("app/ProfileSettingsDialog.tsx", root), "utf8"),
    readFile(new URL("app/globals.css", root), "utf8"),
  ]);

  assert.match(dialog, /Изменения применяются сразу/u);
  assert.match(
    dialog,
    /tab === "notifications" \? \([\s\S]{0,500}Готово[\s\S]{0,200}\) : \(/u,
  );
  assert.match(dialog, /aria-live=\{error \? "assertive" : "polite"\}/u);
  assert.match(dialog, /role=\{error \? "alert" : "status"\}/u);
  assert.match(styles, /\.settings-switch input:focus-visible \+ i\s*\{/u);
  assert.doesNotMatch(
    styles,
    /\.settings-footer\s*>\s*span\s*\{\s*display:\s*none/u,
  );
});

function decodeBase64Url(value) {
  return new Uint8Array(Buffer.from(value, "base64url"));
}

function decodeJson(value) {
  return JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
}

function privateJwk(publicKey, privateKey, keyOps) {
  const raw = decodeBase64Url(publicKey);
  return {
    kty: "EC",
    crv: "P-256",
    x: Buffer.from(raw.slice(1, 33)).toString("base64url"),
    y: Buffer.from(raw.slice(33, 65)).toString("base64url"),
    d: privateKey,
    ext: false,
    key_ops: keyOps,
  };
}

async function hkdf(inputKeyMaterial, salt, info, byteLength) {
  const key = await crypto.subtle.importKey(
    "raw",
    inputKeyMaterial,
    "HKDF",
    false,
    ["deriveBits"],
  );
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info },
      key,
      byteLength * 8,
    ),
  );
}

function concatBytes(...values) {
  const output = new Uint8Array(
    values.reduce((length, value) => length + value.byteLength, 0),
  );
  let offset = 0;
  for (const value of values) {
    output.set(value, offset);
    offset += value.byteLength;
  }
  return output;
}
