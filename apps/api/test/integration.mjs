import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { waitScan, pollVerdict, fixture } from "./minio-check.mjs";
import { keys, stored, control, until, cleaned, download } from "./minio-check.mjs";
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { PrismaClient } from "@prisma/client";
import * as argon2 from "argon2";
import Redis from "ioredis";

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required from the local .env`);
  return value;
}

const postgresUser = process.env.POSTGRES_USER ?? "dchat";
const postgresDatabase = process.env.POSTGRES_DB ?? "dchat";
const postgresPort = process.env.POSTGRES_PORT ?? "5432";
const redisPort = process.env.REDIS_PORT ?? "6379";
const apiPort = process.env.API_PORT ?? "3001";
const databaseUrl =
  process.env.DATABASE_URL ??
  `postgresql://${encodeURIComponent(postgresUser)}:${encodeURIComponent(required("POSTGRES_PASSWORD"))}@127.0.0.1:${postgresPort}/${postgresDatabase}?schema=public`;
const redisUrl =
  process.env.REDIS_URL ??
  `redis://:${encodeURIComponent(required("REDIS_PASSWORD"))}@127.0.0.1:${redisPort}/0`;
const apiBaseUrl =
  process.env.DCHAT_TEST_API_BASE_URL ??
  `http://127.0.0.1:${apiPort}/api/v1`;
const mailBaseUrl = process.env.DCHAT_TEST_MAIL_BASE_URL;
let testAddress = 10;

const prisma = new PrismaClient({
  datasources: { db: { url: databaseUrl } },
});
const redis = new Redis(redisUrl, {
  lazyConnect: true,
  maxRetriesPerRequest: 2,
});

const marker = randomUUID();
const password = "Integration-bootstrap-owner-password";
const email = "bootstrap-owner@example.test";
let tenant;
let user;
let chat;
let otherTenant;
let otherUser;
let otherChat;
let otherMessage;
let session;

before(async () => {
  await redis.connect();
  await mailRequest("/control", {
    method: "PUT",
    body: { failDelivery: false },
  });
});

async function createChatFixtures() {
  chat = await prisma.chat.create({
    data: {
      tenantId: tenant.id,
      createdById: user.id,
      type: "GROUP",
      title: "Integration test chat",
    },
  });
  await prisma.chatMember.create({
    data: {
      tenantId: tenant.id,
      chatId: chat.id,
      userId: user.id,
      role: "OWNER",
    },
  });

  otherTenant = await prisma.tenant.create({
    data: {
      slug: `integration-other-${marker}`,
      name: "Other integration test tenant",
    },
  });
  otherUser = await prisma.user.create({
    data: {
      tenantId: otherTenant.id,
      email: `other-${marker}@example.test`,
      displayName: "Other integration test user",
      passwordHash: await argon2.hash(password),
      roles: ["ADMIN"],
      status: "ACTIVE",
    },
  });
  otherChat = await prisma.chat.create({
    data: {
      tenantId: otherTenant.id,
      createdById: otherUser.id,
      type: "GROUP",
      title: "Other integration test chat",
    },
  });
  otherMessage = await prisma.message.create({
    data: {
      tenantId: otherTenant.id,
      chatId: otherChat.id,
      senderId: otherUser.id,
      text: "Other tenant message",
    },
  });
}

after(async () => {
  for (const currentTenant of [tenant, otherTenant]) {
    if (!currentTenant) continue;
    await redis.del(`dchat:tenant-limits:${currentTenant.id}`);
    await prisma.$transaction(async (transaction) => {
      await transaction.emailVerification.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.invitation.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.authRequest.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.refreshToken.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.messageRead.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.conversationPin.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.messageReaction.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.messageReport.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.message.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.mediaObject.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.operationRequest.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.outboxEvent.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.auditLog.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.conversationNotificationPreference.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.globalNotificationPreference.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.contact.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.userConversationPin.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.chatMember.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.chat.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.user.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.tenant.delete({ where: { id: currentTenant.id } });
      await transaction.mediaCleanup.deleteMany({ where: { tenantId: currentTenant.id } });
    });
  }
  await prisma.$disconnect();
  if (redis.status !== "end") await redis.quit();
});

async function request(path, { method = "GET", token, body, ip } = {}) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(ip ? { "x-forwarded-for": ip } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
  };
}

async function mailRequest(path, { method = "GET", body } = {}) {
  assert.ok(mailBaseUrl, "The integration mail capture URL is required");
  const response = await fetch(`${mailBaseUrl}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  return response.json();
}

function fingerprint(value) {
  return createHmac("sha256", required("DCHAT_AUTH_SECRET"))
    .update(value, "utf8")
    .digest("hex");
}

async function clearSendRateLimit(userId) {
  const bucket = fingerprint(
    ["auth-rate-v1", "verify-send-email", "all-addresses", userId].join(":"),
  );
  await redis.del(`dchat:auth:rate:${bucket}`);
}

async function clearRegistrationRateLimits(emailAddress, ip) {
  const buckets = [
    ["register-ip", ip, ""],
    ["register-account", "all-addresses", emailAddress],
  ];
  await redis.del(
    ...buckets.map((parts) => {
      const bucket = fingerprint(["auth-rate-v1", ...parts].join(":"));
      return `dchat:auth:rate:${bucket}`;
    }),
  );
}

async function verificationCode(emailAddress, challenge) {
  const challengeHash = createHash("sha256").update(challenge).digest("hex");
  const { messages } = await mailRequest("/messages");
  const message = messages.findLast(
    (item) =>
      item.to.includes(emailAddress) &&
      item.idempotencyKey === `dchat-verify-${challengeHash}`,
  );
  assert.ok(message, "Verification email was not captured");
  const match = message.text.match(/Ваш код DChat: (\d{8})/);
  assert.ok(match, "Verification email has no eight-digit code");
  return match[1];
}

async function startRegistration(label, organizationSlug = tenant.slug) {
  const ip = `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`;
  const body = {
    organizationSlug,
    email: `${label}-${randomUUID()}@example.test`,
    displayName: `Integration ${label}`,
    password: `Registration-${randomUUID()}-password`,
    clientNonce: `${label}-${randomUUID()}`,
  };
  const response = await request("/auth/register", {
    method: "POST",
    body,
    ip,
  });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  assert.equal(response.body.tokens, undefined);
  assert.equal(response.body.code, undefined);
  assert.match(response.body.verification.challenge, /^[A-Za-z0-9_-]{43}$/);
  const code = await verificationCode(
    body.email,
    response.body.verification.challenge,
  );
  const registeredUser = await prisma.user.findUniqueOrThrow({
    where: {
      tenantId_email: {
        tenantId: organizationSlug === otherTenant.slug ? otherTenant.id : tenant.id,
        email: body.email,
      },
    },
  });
  return { body, ip, response, code, registeredUser };
}

test("NestJS works with real PostgreSQL and Redis", async (t) => {
  await t.test("concurrent owner bootstrap creates exactly one active owner and session", async (t) => {
    const makeBody = (label) => ({
      email,
      displayName: "Integration owner bootstrap",
      password,
      clientNonce: `${label}-${randomUUID()}`,
    });
    const bodies = [makeBody("owner-a"), makeBody("owner-b")];
    const requests = [bodies[0], bodies[0], bodies[1], bodies[1]];
    await clearRegistrationRateLimits(email, "198.51.100.9");
    if ((await prisma.tenant.count()) === 0) {
      const messagesBefore = (await mailRequest("/messages")).messages.length;
      const responses = await Promise.all(
        requests.map((body) =>
          request("/auth/register", {
            method: "POST",
            body,
            ip: "198.51.100.9",
          }),
        ),
      );
      assert.deepEqual(
        responses.map((response) => response.status).sort(),
        [200, 201, 409, 409],
        JSON.stringify(responses),
      );
      const created = responses.find((response) => response.status === 201);
      const duplicated = responses.find((response) => response.status === 200);
      assert.equal(created.body.deduplicated, false);
      assert.equal(duplicated.body.deduplicated, true);
      assert.equal(duplicated.body.user.id, created.body.user.id);
      assert.deepEqual(created.body.user.roles, ["OWNER"]);
      assert.ok(created.body.tokens.accessToken);
      assert.ok(created.body.tokens.refreshToken);
      assert.equal(created.body.verification, undefined);

      user = await prisma.user.findUniqueOrThrow({
        where: { id: created.body.user.id },
      });
      tenant = await prisma.tenant.findUniqueOrThrow({
        where: { id: user.tenantId },
      });
      assert.equal(user.status, "ACTIVE");
      assert.equal(user.email, email);
      assert.notEqual(user.passwordHash, password);
      assert.ok(await argon2.verify(user.passwordHash, password));
      assert.equal(tenant.name, "Integration bootstrap workspace");
      assert.equal(await prisma.tenant.count(), 1);
      assert.equal(await prisma.user.count(), 1);
      assert.equal(await prisma.emailVerification.count(), 0);
      assert.equal(
        (await mailRequest("/messages")).messages.length,
        messagesBefore,
      );
      assert.equal(
        await prisma.auditLog.count({
          where: {
            tenantId: tenant.id,
            actorId: user.id,
            action: "auth.local.owner_bootstrap",
          },
        }),
        1,
      );

      assert.ok(duplicated.body.tokens.refreshToken);
      const me = await request("/auth/me", {
        token: duplicated.body.tokens.accessToken,
      });
      assert.equal(me.status, 200);
      assert.equal(me.body.id, user.id);
    } else {
      t.skip("Owner bootstrap requires an empty integration database");
      tenant = await prisma.tenant.create({
        data: {
          slug: `integration-${marker}`,
          name: "Integration test tenant",
        },
      });
      user = await prisma.user.create({
        data: {
          tenantId: tenant.id,
          email,
          displayName: "Integration test owner",
          passwordHash: await argon2.hash(password),
          roles: ["OWNER"],
          status: "ACTIVE",
        },
      });
    }
    await createChatFixtures();
  });

  await t.test("media enforces chat, tenant and uploader boundaries and preserves shared references", async () => {
    const target = await prisma.chat.create({
      data: { tenantId: tenant.id, createdById: user.id, type: "GROUP", title: "Медиа " + randomUUID() },
    });
    const create = (overrides = {}) => prisma.mediaObject.create({ data: {
      tenantId: tenant.id, chatId: target.id, uploaderId: user.id,
      objectKey: randomUUID(), fileName: "клип 🎥.webm", mimeType: "video/webm",
      size: 100 * 1024 * 1024, purpose: "VIDEO_MESSAGE", durationMs: 21600000, ...overrides,
    } });
    const media = await create();
    await assert.rejects(create({ uploaderId: otherUser.id }), { code: "P2003" });
    await assert.rejects(create({ chatId: otherChat.id }), { code: "P2003" });
    await assert.rejects(create({ objectKey: media.objectKey }), { code: "P2002" });
    const attach = (destination, id) => prisma.message.create({ data: {
      tenantId: destination.tenantId, chatId: destination.id, kind: "VIDEO", mediaId: id,
    } });
    await assert.rejects(attach(otherChat, media.id), { code: "P2003" });
    await assert.rejects(attach(chat, media.id), { code: "P2003" });
    await attach(target, media.id);
    await attach(target, media.id);
    await assert.rejects(prisma.mediaObject.delete({ where: { id: media.id } }), { code: "P2003" });
    assert.equal(await prisma.message.count({ where: { mediaId: media.id } }), 2);
    await prisma.chat.delete({ where: { id: target.id } });
    assert.equal((await prisma.mediaCleanup.findUniqueOrThrow({ where: { objectKey: media.objectKey } })).tenantId, tenant.id);
    assert.equal(await prisma.mediaObject.count({ where: { id: media.id } }), 0);
    assert.equal(await prisma.message.count({ where: { mediaId: media.id } }), 0);
  });

  await t.test("media checks size, duration, lifecycle and single current avatar", async () => {
    const create = (overrides = {}) => prisma.mediaObject.create({ data: {
      tenantId: tenant.id, uploaderId: user.id, objectKey: randomUUID(),
      fileName: "头像.png", mimeType: "image/png", size: 5242880, purpose: "AVATAR", ...overrides,
    } });
    const voice = { purpose: "VOICE", chatId: chat.id, mimeType: "audio/ogg", fileName: "звук.ogg" };
    for (const [invalid, rule] of [
      [{ size: 0 }, "size"], [{ size: 5242881 }, "size"],
      [{ ...voice, size: 26214401 }, "size"],
      [{ purpose: "ATTACHMENT", chatId: chat.id, size: 104857601 }, "size"],
      [{ durationMs: 1 }, "duration"], [{ ...voice, durationMs: 0 }, "duration"],
      [{ ...voice, durationMs: 21600001 }, "duration"],
      [{ chatId: chat.id }, "scope"], [{ purpose: "ATTACHMENT" }, "scope"],
      [{ status: "DELETED" }, "deleted"], [{ deletedAt: new Date() }, "deleted"],
    ]) await assert.rejects(create(invalid), new RegExp("MediaObject_" + rule + "_check"));
    const recording = await create({ ...voice, size: 26214400, durationMs: 1 });
    const avatar = await create();
    await assert.rejects(create(), { code: "P2002" });
    await assert.rejects(prisma.message.create({ data: {
      tenantId: tenant.id, chatId: chat.id, kind: "IMAGE", mediaId: avatar.id,
    } }), { code: "P2003" });
    await prisma.mediaObject.update({
      where: { id: avatar.id }, data: { status: "DELETED", deletedAt: new Date() },
    });
    const replacement = await create({ size: 1 });
    await prisma.mediaObject.deleteMany({ where: { id: { in: [recording.id, avatar.id, replacement.id] } } });
  });

  await t.test("readiness checks both dependencies", async () => {
    const response = await request("/health/ready");
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.dependencies, {
      postgres: "ok",
      redis: "ok",
    });
  });

  await t.test("protected endpoints reject an anonymous caller", async () => {
    for (const path of ["/chats", "/auth/me"]) {
      const response = await request(path);
      assert.equal(response.status, 401, path);
    }
  });

  await t.test("login rejects malformed input", async () => {
    const response = await request("/auth/login", {
      method: "POST",
      body: {},
    });
    assert.equal(response.status, 400);
  });

  await t.test("login rejects an invalid password", async () => {
    const response = await request("/auth/login", {
      method: "POST",
      body: {
        organizationSlug: tenant.slug,
        email,
        password: "incorrect-password",
      },
    });
    assert.equal(response.status, 401);
  });

  await t.test("registration validates input and workspace selection", async () => {
    for (const body of [
      {},
      {
        organizationSlug: tenant.slug,
        email: `weak-${marker}@example.test`,
        displayName: "Weak password",
        password: "            ",
        clientNonce: `weak-${marker}`,
      },
      {
        organizationSlug: tenant.slug,
        email: `extra-${marker}@example.test`,
        displayName: "Unexpected field",
        password: `Registration-${marker}-password`,
        clientNonce: `extra-${marker}`,
        unexpected: true,
      },
    ]) {
      const response = await request("/auth/register", {
        method: "POST",
        body,
        ip: "198.51.100.9",
      });
      assert.equal(response.status, 400);
    }

    const missingWorkspace = await request("/auth/register", {
      method: "POST",
      body: {
        organizationSlug: "missing-integration-workspace",
        email: `workspace-${marker}@example.test`,
        displayName: "Missing workspace",
        password: `Registration-${marker}-password`,
        clientNonce: `workspace-${marker}`,
      },
      ip: "198.51.100.9",
    });
    assert.equal(missingWorkspace.status, 503);
    assert.equal(
      missingWorkspace.body.code,
      "REGISTRATION_WORKSPACE_NOT_CONFIGURED",
    );
  });

  await t.test("registration is idempotent and email verification issues a session", async () => {
    const registration = await startRegistration("success");
    const { body, ip, response, code, registeredUser } = registration;
    const challenge = response.body.verification.challenge;
    assert.equal(response.body.deduplicated, false);
    assert.equal(response.body.verification.email, body.email);
    assert.equal(registeredUser.status, "INVITED");
    assert.equal(registeredUser.tenantId, tenant.id);
    assert.notEqual(registeredUser.passwordHash, body.password);
    assert.ok(await argon2.verify(registeredUser.passwordHash, body.password));

    const storedVerification = await prisma.emailVerification.findUniqueOrThrow({
      where: {
        tenantId_userId: {
          tenantId: tenant.id,
          userId: registeredUser.id,
        },
      },
    });
    assert.match(storedVerification.challengeHash, /^[a-f0-9]{64}$/);
    assert.match(storedVerification.codeHash, /^[a-f0-9]{64}$/);
    assert.notEqual(storedVerification.challengeHash, challenge);
    assert.notEqual(storedVerification.codeHash, code);

    const nonceHash = fingerprint(`auth-register-nonce:${body.clientNonce}`);
    const storedRequest = await prisma.authRequest.findUniqueOrThrow({
      where: {
        scope_nonceHash: { scope: "local.register", nonceHash },
      },
    });
    assert.equal(storedRequest.resultUserId, registeredUser.id);
    assert.match(storedRequest.requestHash, /^[a-f0-9]{64}$/);
    assert.notEqual(storedRequest.nonceHash, body.clientNonce);

    const conflict = await request("/auth/register", {
      method: "POST",
      body: { ...body, displayName: "Changed registration payload" },
      ip,
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, "IDEMPOTENCY_KEY_REUSED");

    await clearSendRateLimit(registeredUser.id);
    const replay = await request("/auth/register", {
      method: "POST",
      body,
      ip,
    });
    assert.equal(replay.status, 202);
    assert.equal(replay.body.deduplicated, true);
    const replayChallenge = replay.body.verification.challenge;
    const replayCode = await verificationCode(body.email, replayChallenge);

    const oldChallenge = await request("/auth/verify-email", {
      method: "POST",
      body: { challenge, code },
      ip,
    });
    assert.equal(oldChallenge.status, 400);
    assert.equal(oldChallenge.body.code, "INVALID_VERIFICATION_CODE");

    const verified = await request("/auth/verify-email", {
      method: "POST",
      body: { challenge: replayChallenge, code: replayCode },
      ip,
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(verified.body.user.id, registeredUser.id);
    assert.ok(verified.body.tokens.accessToken);
    assert.ok(verified.body.tokens.refreshToken);
    const me = await request("/auth/me", {
      token: verified.body.tokens.accessToken,
    });
    assert.equal(me.status, 200);
    assert.equal(me.body.tenantId, tenant.id);

    const consumed = await prisma.emailVerification.findUniqueOrThrow({
      where: { challengeHash: createHash("sha256").update(replayChallenge).digest("hex") },
    });
    assert.ok(consumed.consumedAt);
    assert.equal(consumed.attempts, 1);
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: registeredUser.id,
          action: "auth.local.email_verified",
        },
      }),
      1,
    );

    const reused = await request("/auth/verify-email", {
      method: "POST",
      body: { challenge: replayChallenge, code: replayCode },
      ip,
    });
    assert.equal(reused.status, 400);
    const activeAccount = await request("/auth/register", {
      method: "POST",
      body: { ...body, clientNonce: `active-${randomUUID()}` },
      ip,
    });
    assert.equal(activeAccount.status, 409);
    assert.equal(activeAccount.body.code, "ACCOUNT_EXISTS");
  });

  await t.test("five wrong codes lock the challenge", async () => {
    const { response, code, ip, registeredUser } =
      await startRegistration("attempts");
    const wrongCode = code === "00000000" ? "11111111" : "00000000";
    const challenge = response.body.verification.challenge;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const invalid = await request("/auth/verify-email", {
        method: "POST",
        body: { challenge, code: wrongCode },
        ip,
      });
      assert.equal(invalid.status, 400);
    }
    const stored = await prisma.emailVerification.findUniqueOrThrow({
      where: { challengeHash: createHash("sha256").update(challenge).digest("hex") },
    });
    assert.equal(stored.attempts, 5);
    const locked = await request("/auth/verify-email", {
      method: "POST",
      body: { challenge, code },
      ip,
    });
    assert.equal(locked.status, 400);
    const current = await prisma.user.findUniqueOrThrow({
      where: { id: registeredUser.id },
    });
    assert.equal(current.status, "INVITED");
  });

  await t.test("expired codes and replaced credentials are rejected", async () => {
    const expired = await startRegistration("expired");
    const expiredHash = createHash("sha256")
      .update(expired.response.body.verification.challenge)
      .digest("hex");
    await prisma.emailVerification.update({
      where: { challengeHash: expiredHash },
      data: { expiresAt: new Date("2000-01-01T00:00:00.000Z") },
    });
    const expiredResult = await request("/auth/verify-email", {
      method: "POST",
      body: {
        challenge: expired.response.body.verification.challenge,
        code: expired.code,
      },
      ip: expired.ip,
    });
    assert.equal(expiredResult.status, 400);

    const replaced = await startRegistration("credential");
    await prisma.user.update({
      where: { id: replaced.registeredUser.id },
      data: { passwordHash: await argon2.hash(`Replacement-${randomUUID()}`) },
    });
    const replacedResult = await request("/auth/verify-email", {
      method: "POST",
      body: {
        challenge: replaced.response.body.verification.challenge,
        code: replaced.code,
      },
      ip: replaced.ip,
    });
    assert.equal(replacedResult.status, 400);
    const current = await prisma.user.findUniqueOrThrow({
      where: { id: replaced.registeredUser.id },
    });
    assert.equal(current.status, "INVITED");
  });

  await t.test("parallel verification consumes a challenge exactly once", async () => {
    const registration = await startRegistration("parallel");
    const payload = {
      challenge: registration.response.body.verification.challenge,
      code: registration.code,
    };
    const results = await Promise.all([
      request("/auth/verify-email", {
        method: "POST",
        body: payload,
        ip: registration.ip,
      }),
      request("/auth/verify-email", {
        method: "POST",
        body: payload,
        ip: registration.ip,
      }),
    ]);
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 400]);
    assert.equal(
      await prisma.refreshToken.count({
        where: { userId: registration.registeredUser.id },
      }),
      1,
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          actorId: registration.registeredUser.id,
          action: "auth.local.email_verified",
        },
      }),
      1,
    );
  });

  await t.test("registration keeps users isolated by tenant", async () => {
    const registration = await startRegistration("isolation", otherTenant.slug);
    assert.equal(registration.registeredUser.tenantId, otherTenant.id);
    const verified = await request("/auth/verify-email", {
      method: "POST",
      body: {
        challenge: registration.response.body.verification.challenge,
        code: registration.code,
      },
      ip: registration.ip,
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.user.tenantId, otherTenant.id);
    const chats = await request("/chats/page?limit=100", {
      token: verified.body.tokens.accessToken,
    });
    assert.equal(chats.status, 200);
    assert.equal(chats.body.items.some((item) => item.id === chat.id), false);
  });

  await t.test("mail failure removes the challenge and can be retried", async () => {
    await mailRequest("/control", {
      method: "PUT",
      body: { failDelivery: true },
    });
    const body = {
      organizationSlug: tenant.slug,
      email: `mail-failure-${randomUUID()}@example.test`,
      displayName: "Integration mail failure",
      password: `Registration-${randomUUID()}-password`,
      clientNonce: `mail-failure-${randomUUID()}`,
    };
    const ip = `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`;
    try {
      const failed = await request("/auth/register", {
        method: "POST",
        body,
        ip,
      });
      assert.equal(failed.status, 503);
      assert.equal(failed.body.code, "EMAIL_DELIVERY_FAILED");
      const invited = await prisma.user.findUniqueOrThrow({
        where: {
          tenantId_email: { tenantId: tenant.id, email: body.email },
        },
      });
      assert.equal(
        await prisma.emailVerification.count({ where: { userId: invited.id } }),
        0,
      );
      await clearSendRateLimit(invited.id);
    } finally {
      await mailRequest("/control", {
        method: "PUT",
        body: { failDelivery: false },
      });
    }

    const retry = await request("/auth/register", {
      method: "POST",
      body,
      ip,
    });
    assert.equal(retry.status, 202);
    assert.equal(retry.body.deduplicated, true);
    const code = await verificationCode(
      body.email,
      retry.body.verification.challenge,
    );
    const verified = await request("/auth/verify-email", {
      method: "POST",
      body: { challenge: retry.body.verification.challenge, code },
      ip,
    });
    assert.equal(verified.status, 200);
  });

  await t.test("unfinished idempotent registration returns a conflict", async () => {
    const body = {
      organizationSlug: tenant.slug,
      email: `progress-${randomUUID()}@example.test`,
      displayName: "Integration in progress",
      password: `Registration-${randomUUID()}-password`,
      clientNonce: `progress-${randomUUID()}`,
    };
    const nonceHash = fingerprint(`auth-register-nonce:${body.clientNonce}`);
    const requestHash = fingerprint(
      JSON.stringify([
        "auth-register-v1",
        body.organizationSlug,
        body.email,
        body.displayName,
        body.password,
      ]),
    );
    await prisma.authRequest.create({
      data: {
        scope: "local.register",
        nonceHash,
        requestHash,
        tenantId: tenant.id,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const response = await request("/auth/register", {
      method: "POST",
      body,
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
    });
    assert.equal(response.status, 409);
    assert.equal(response.body.code, "REGISTRATION_IN_PROGRESS");
    assert.equal(
      await prisma.user.count({
        where: { tenantId: tenant.id, email: body.email },
      }),
      0,
    );
  });

  await t.test("owner can log in and rotate a refresh token", async () => {
    const response = await request("/auth/login", {
      method: "POST",
      body: {
        organizationSlug: tenant.slug,
        email,
        password,
        deviceName: "Docker integration test",
      },
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.user.tenantId, tenant.id);
    assert.ok(response.body.tokens.accessToken);
    session = response.body;

    const refreshed = await request("/auth/refresh", {
      method: "POST",
      body: { refreshToken: session.tokens.refreshToken },
    });
    assert.equal(refreshed.status, 200);
    assert.notEqual(
      refreshed.body.tokens.refreshToken,
      session.tokens.refreshToken,
    );
  });

  const rawUpload = (id, mime, bytes, purpose = "attachment", token = session.tokens.accessToken) => {
    const form = new FormData();
    form.set("purpose", purpose);
    form.set("file", new Blob([bytes], { type: mime }), "Файл " + randomUUID() + ".txt");
    return fetch(apiBaseUrl + "/conversations/" + id + "/media", {
      method: "POST", signal:AbortSignal.timeout(25000), headers: token ? { authorization: "Bearer " + token } : {}, body: form,
    });
  };

  const upload = async (...args) => {
    const response = await rawUpload(...args);
    if (!response.ok) return response;
    assert.equal(response.status,202);
    const payload = await response.json();
    await pollVerdict(payload, apiBaseUrl, session.tokens.accessToken);
    return Response.json(payload, {status:response.status});
  };

  await t.test("media refuses unauthorized, foreign, disabled, empty and mislabeled uploads before storage", async () => {
    const text = "проверка " + randomUUID();
    assert.equal((await upload(chat.id, "text/plain", text, "attachment", null)).status, 401);
    assert.equal((await upload(otherChat.id, "text/plain", text)).status, 403);
    assert.equal((await upload(chat.id, "audio/ogg", text, "voice")).status, 403);
    assert.equal((await upload(chat.id, "video/mp4", text, "video-message")).status, 403);
    assert.equal((await upload(chat.id, "text/plain", "")).status, 413);
    assert.equal((await upload(chat.id, "image/png", text)).status, 415);
    assert.equal((await upload(chat.id, "text/plain", Buffer.from([0, 255, 0]))).status, 415);
    assert.deepEqual((await keys()), []);
  });

  await t.test("media streams above the JSON body limit and commits metadata and audit together", async () => {
    const text = randomUUID() + "я".repeat(1024 * 1024);
    const response = await upload(chat.id, "text/plain", text);
    const result = await response.json();
    assert.equal(response.status, 202, JSON.stringify(result));
    const { upload: file } = result;
    assert.equal(file.conversationId, chat.id);
    assert.equal(file.size, Buffer.byteLength(text));
    assert.equal(file.mimeType, "text/plain");
    assert.ok(file.fileName.startsWith("Файл "));
    assert.equal(file.objectKey, undefined);
    const row = await prisma.mediaObject.findUniqueOrThrow({ where: { id: file.id } });
    assert.equal(row.uploaderId, user.id);
    assert.equal(row.tenantId, tenant.id);
    assert.equal(await prisma.auditLog.count({ where: {
      tenantId: tenant.id, action: "media.upload", resourceId: file.id,
    } }), 1);
    assert.deepEqual((await keys()), [row.objectKey]);
    await stored(row,Buffer.from(text));
    const get=await fetch(apiBaseUrl+"/media/"+file.id,{headers:{authorization:"Bearer "+session.tokens.accessToken}});
    assert.ok(get.headers.get("content-disposition").endsWith(encodeURIComponent(file.fileName)));
    await download(get,Buffer.from(text),"text/plain");
    const deleted=await fetch(apiBaseUrl+"/media/"+file.id,{method:"DELETE",headers:{authorization:"Bearer "+session.tokens.accessToken}});
    assert.equal((await deleted.json()).storageDeleted,true);
    await prisma.mediaObject.delete({ where: { id: file.id } });
  });

  await t.test("media compensates a completed PUT when posting rights change before commit", async () => {
    const where = { tenantId_chatId_userId: { tenantId: tenant.id, chatId: chat.id, userId: user.id } };
    const beforeCount = await prisma.mediaObject.count({ where: { tenantId: tenant.id } });
    for (const failure of ["posting","membership","db"]) {
      await control("hold");
      const payload=randomUUID();
      const sending=upload(chat.id,"text/plain",payload);
      let collision;
      const member=await prisma.chatMember.findUniqueOrThrow({where});
      try {
        await until("real PUT acknowledgement",async()=> (await control("state")).pending,8000);
        const objects=await keys();
        assert.equal(objects.length,1);
        const key=objects[0], id=key.split("/").at(-1);
        await stored({objectKey:key,size:payload.length,mimeType:"text/plain"},Buffer.from(payload));
        if(failure==="posting") await prisma.chatMember.update({where,data:{canPost:false}});
        if(failure==="membership") await prisma.chatMember.delete({where});
        if(failure==="db"){
          // Force a real PK conflict without a trigger, migration or product hook.
          collision=await prisma.mediaObject.create({data:{
            id,tenantId:tenant.id,uploaderId:user.id,chatId:chat.id,objectKey:randomUUID(),
            purpose:"ATTACHMENT",fileName:"collision.txt",mimeType:"text/plain",size:1,status:"DELETED",deletedAt:new Date(),
          }});
        }
        await control("normal");
        const response=await sending;
        if(failure==="db") assert.ok([409,500].includes(response.status),"DB conflict "+response.status);
        else assert.equal(response.status,403);
        assert.deepEqual(await keys(),[]);
        assert.equal(await prisma.mediaObject.count({where:{objectKey:key}}),0);
        assert.equal(await prisma.auditLog.count({where:{resourceId:id,action:"media.upload"}}),0);
      } finally {
        await control("normal");
        await sending;
        if(collision) await prisma.mediaObject.delete({where:{id:collision.id}});
        await prisma.chatMember.upsert({where,create:member,update:{canPost:member.canPost}});
      }
      assert.equal(await prisma.mediaObject.count({ where: { tenantId: tenant.id } }), beforeCount);
    }
  });

  let foreignAvToken;
  const mediaRequest = (id, method = "GET", range) => fetch(apiBaseUrl + "/media/" + id, {
    method, headers: { authorization: "Bearer " + session.tokens.accessToken, ...(range && {range}) },
  });

  await t.test("private media ranges, invisible links, repeat cleanup and foreign tenant", async () => {
    const text = randomUUID();
    const { upload: file } = await (await upload(chat.id, "text/plain", text)).json();
    const actual=await prisma.mediaObject.findUniqueOrThrow({where:{id:file.id}});
    await stored(actual,Buffer.from(text));
    const url=apiBaseUrl+"/media/"+file.id;
    assert.equal((await fetch(url,{headers:{range:"bytes=0-1"}})).status,401);
    const foreignLogin=await request("/auth/login",{method:"POST",body:{
      organizationSlug:otherTenant.slug,email:otherUser.email,password,deviceName:"MinIO isolation",
    }});
    assert.equal(foreignLogin.status,200);
    foreignAvToken=foreignLogin.body.tokens.accessToken;
    const headers={authorization:"Bearer "+foreignLogin.body.tokens.accessToken,range:"bytes=0-1"};
    assert.equal((await fetch(url,{headers})).status,404);
    assert.equal((await fetch(url,{headers:{...headers,range:"bytes=-"}})).status,404);
    await prisma.user.update({where:{id:user.id},data:{status:"SUSPENDED"}});
    try {assert.equal((await mediaRequest(file.id,"GET","bytes=0-2")).status,401)}
    finally {await prisma.user.update({where:{id:user.id},data:{status:"ACTIVE"}})}
    const full = await mediaRequest(file.id);
    await download(full.clone(),Buffer.from(text),"text/plain");
    assert.equal(full.headers.get("accept-ranges"),"bytes");
    assert.equal(full.status, 200);
    assert.match(full.headers.get("cache-control"), /private.*no-store/);
    assert.equal(full.headers.get("x-content-type-options"), "nosniff");
    assert.equal(await full.text(), text);
    for (const [range, start, end] of [["bytes=2-8",2,8],["bytes=-4",32,35],["bytes=30-",30,35],["bytes=34-99",34,35]]) {
      const part = await mediaRequest(file.id, "GET", range);
      assert.equal(part.status, 206);
      assert.equal(part.headers.get("content-range"), "bytes " + start + "-" + end + "/36");
      await download(part.clone(),Buffer.from(text.slice(start,end+1)),"text/plain","bytes "+start+"-"+end+"/36");
      assert.equal(await part.text(), text.slice(start, end+1));
    }
    for (const value of ["bytes=-0","bytes=36-","bytes=4-1","bytes=0-1,4-5","bytes=-"]) {
      const invalid=await mediaRequest(file.id, "GET", value);
      assert.equal(invalid.status,416);
      assert.equal(invalid.headers.has("content-range"),false);
      assert.ok(!(await invalid.text()).includes(text));
    }
    const foreign = await prisma.mediaObject.create({ data: {
      tenantId: otherTenant.id, chatId: otherChat.id, uploaderId: otherUser.id, purpose: "ATTACHMENT",
      objectKey: randomUUID(), fileName: "foreign.txt", mimeType: "text/plain", size: 2,
    } });
    for (const method of ["GET","DELETE"]) assert.equal((await mediaRequest(foreign.id, method)).status, 404);
    const link = await prisma.message.create({ data: {
      tenantId: tenant.id, chatId: chat.id, senderId: user.id, kind: "FILE", mediaId: file.id, deletedAt: new Date(),
    } });
    assert.equal((await mediaRequest(file.id)).status, 404);
    assert.equal((await mediaRequest(file.id, "DELETE")).status, 409);
    await prisma.message.delete({ where: { id: link.id } });
    for (const deduplicated of [false, true]) {
      const result = await (await mediaRequest(file.id, "DELETE")).json();
      assert.deepEqual(result, {deleted: true, storageDeleted: true, deduplicated});
    }
    assert.equal((await mediaRequest(file.id)).status, 404);
    assert.equal(await prisma.auditLog.count({where: {resourceId: file.id, action: "media.delete_orphan"}}), 1);
    assert.deepEqual((await keys()), []);
  });

  await t.test("MinIO unavailable PUT, retry and durable orphan cleanup after API restart",async()=>{
    const bytes=Buffer.from(randomUUID());
    const before=await prisma.mediaObject.count({where:{chatId:chat.id}});
    await control("deny-put");
    try {
      assert.equal((await upload(chat.id,"text/plain",bytes)).status,503);
      assert.deepEqual(await keys(),[]);
      assert.equal(await prisma.mediaObject.count({where:{chatId:chat.id}}),before);
    } finally {await control("normal")}
    const res=await upload(chat.id,"text/plain",bytes);
    assert.equal(res.status,202);
    const id=(await res.json()).upload.id;
    const row=await prisma.mediaObject.findUniqueOrThrow({where:{id}});
    await stored(row,bytes);
    const task=()=>prisma.mediaCleanup.findUniqueOrThrow({where:{objectKey:row.objectKey}});
    const {pid}=await control("deny-delete");
    try {
      for(const deduplicated of [false,true]){
        const deletion=await mediaRequest(id,"DELETE");
        assert.deepEqual(await deletion.json(),{deleted:true,storageDeleted:false,deduplicated});
        assert.equal((await task()).tenantId,tenant.id);
        await stored(row,bytes);
      }
      assert.equal((await mediaRequest(id)).status,404);
      assert.notEqual((await control("restart")).pid,pid);
      assert.equal((await task()).tenantId,tenant.id);
      await stored(row,bytes);
    } finally {await control("normal")}
    await cleaned(prisma,row.objectKey);
    assert.deepEqual(await keys(),[]);
  });

  await t.test("media bind, idempotency, same-chat forward, resources and deletion race", async () => {
    const token = session.tokens.accessToken;
    const create = async () => {
      const row = await prisma.chat.create({data: {tenantId: tenant.id, createdById: user.id, title: randomUUID(), type: "GROUP"}});
      await prisma.chatMember.create({data: {tenantId: tenant.id, chatId: row.id, userId: user.id, role: "OWNER"}});
      return row.id;
    };
    const source = await create();
    const target = await create();
    const post = (body, id = source) => request("/chats/" + id + "/messages", {
      token, method: "POST", body: { clientMessageId: randomUUID(), ...body },
    });
    try {
      const original=Buffer.from("Источник "+randomUUID());
      const {upload:file} = await (await upload(source, "text/plain", original)).json();
      const body = {clientMessageId:randomUUID(), mediaId:file.id, kind:"FILE", text:"Пример"};
      assert.equal((await post(body,target)).status,400);
      assert.equal((await post({...body,kind:"TEXT"})).status,400);
      const sent = await post(body);
      assert.equal(sent.status,201,JSON.stringify(sent.body));
      assert.equal(sent.body.media.id,file.id);
      assert.equal(sent.body.media.objectKey,undefined);
      assert.equal((await post(body)).body.id,sent.body.id);
      assert.equal((await post({...body,mediaId:randomUUID()})).status,409);
      const forward = {forwardedFromMessageId:sent.body.id};
      assert.equal((await post(forward)).body.media.id,file.id);
      assert.equal((await post(forward,target)).body.code,"MEDIA_FORWARD_REQUIRES_COPY");
      assert.equal((await mediaRequest(file.id,"DELETE")).status,409);
      const copyBody = {...forward,copyMedia:true,clientMessageId:randomUUID()};
      await prisma.chat.update({where:{id:target},data:{historyExportDisabled:true}});
      assert.equal((await post(copyBody,target)).status,403);
      await prisma.chat.update({where:{id:target},data:{historyExportDisabled:false}});
      await control("av-hold");
      const copying = post(copyBody,target);
      try {
        await until("destination scan",async()=> (await control("state")).avPending);
        const row=await prisma.mediaObject.findFirstOrThrow({where:{chatId:target}});
        assert.equal(row.scanStatus,"PENDING");
        assert.equal((await mediaRequest(row.id)).status,404);
        assert.equal(await prisma.message.count({where:{mediaId:row.id}}),0);
      } finally {await control("av-normal")}
      const copied = await copying;
      assert.equal(copied.status,201,JSON.stringify(copied.body));
      assert.notEqual(copied.body.media.id,file.id);
      assert.equal(copied.body.media.conversationId,target);
      assert.equal((await post(copyBody,target)).body.id,copied.body.id);
      assert.equal(await prisma.mediaObject.count({where:{chatId:target}}),1);
      const originalObject = await prisma.mediaObject.findUniqueOrThrow({where:{id:file.id}});
      const copiedObject = await prisma.mediaObject.findUniqueOrThrow({where:{id:copied.body.media.id}});
      assert.notEqual(copiedObject.objectKey,originalObject.objectKey);
      await stored(originalObject,original);
      await stored(copiedObject,original);
      assert.equal((await keys()).length,2);
      assert.equal(await prisma.auditLog.count({where:{action:"media.copy",resourceId:copiedObject.id}}),1);
      assert.equal(await prisma.auditLog.count({where:{action:"chat.message.send",resourceId:copied.body.id}}),1);
      assert.equal(await prisma.message.count({where:{chatId:target,clientMessageId:copyBody.clientMessageId}}),1);
      assert.equal(await (await mediaRequest(copiedObject.id)).text(), await (await mediaRequest(file.id)).text());
      await prisma.chatMember.deleteMany({where:{userId:user.id,chatId:source}});
      assert.equal((await post({...copyBody,clientMessageId:randomUUID()},target)).status,403);
      assert.equal((await mediaRequest(file.id)).status,403);
      assert.equal((await mediaRequest(file.id,"GET","bytes=0-1")).status,403);
      assert.equal((await mediaRequest(copiedObject.id)).status,200);
      await prisma.chatMember.create({data:{tenantId:tenant.id,userId:user.id,chatId:source,role:"OWNER"}});
      assert.equal((await request("/chats/"+target,{method:"DELETE",token})).status,200);
      await cleaned(prisma,copiedObject.objectKey);
      await stored(originalObject,original);
      await download(await mediaRequest(file.id),original,"text/plain");
      const history = await request("/chats/"+source+"/messages",{token});
      assert.equal(history.body.items[0].media.id,file.id);
      await post({text:"https://example.test/abc https://example.test/abc"});
      const resources = await request("/conversations/"+source+"/media",{token});
      assert.equal(resources.body.media.length,2);
      assert.equal(resources.body.links.length,1);
      assert.deepEqual(resources.body.recordingAccess,{voice:false,video:false});
      const {upload:race} = await (await upload(source,"text/plain",randomUUID())).json();
      const [attach,remove] = await Promise.all([post({kind:"FILE",mediaId:race.id}),mediaRequest(race.id,"DELETE")]);
      assert.ok((attach.status===201 && remove.status===409)||(attach.status===400 && remove.status===200));
      const linked = await prisma.message.count({where:{mediaId:race.id}});
      assert.equal(linked,attach.status===201?1:0);
    } finally {
      await prisma.chat.deleteMany({where:{id:{in:[source,target]}}});
      await until("chat cascade",async()=>!(await keys()).length,95000);
    }
  });

  await t.test("profile avatar rejects invalid uploads and retires only the replaced object", async () => {
    const headers = {authorization: "Bearer " + session.tokens.accessToken};
    const endpoint = apiBaseUrl + "/profile/avatar";
    const send = (bytes, type = "image/png") => {
      const form = new FormData();
      form.append("file",new Blob([bytes],{type}),randomUUID()+".png");
      return fetch(endpoint,{method:"POST",headers,body:form});
    };
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=","base64");
    assert.equal((await send(randomUUID())).status,415);
    assert.equal((await send(png,"text/plain")).status,415);
    assert.equal((await send(Buffer.alloc(5242881))).status,413);
    const route = apiBaseUrl + "/users/" + user.id + "/avatar";
    const get = () => fetch(route,{headers});
    assert.equal((await get()).status,404);
    let previous;
    for (let i=0;i<2;i++) {
      if(previous)await control("deny-delete");
      try {
      const response = await send(png);
      await waitScan(response,apiBaseUrl,session.tokens.accessToken);
      assert.equal((await prisma.user.findUniqueOrThrow({where:{id:user.id}})).avatarUrl,"/api/v1/users/" + user.id + "/avatar");
      const image = await get();
      assert.equal(image.headers.get("content-type"),"image/png");
      assert.deepEqual(Buffer.from(await image.arrayBuffer()),png);
      assert.equal(await prisma.mediaObject.count({where:{tenantId:tenant.id,uploaderId:user.id,purpose:"AVATAR",status:"AVAILABLE"}}),1);
      const avatar = await prisma.mediaObject.findFirstOrThrow({where:{tenantId:tenant.id,purpose:"AVATAR",status:"AVAILABLE"}});
      assert.equal((await mediaRequest(avatar.id)).status,404);
      assert.equal((await mediaRequest(avatar.id,"DELETE")).status,404);
      await stored(avatar,png);
      await download(await get(),png,"image/png");
      if(previous){
        assert.notEqual(previous.objectKey,avatar.objectKey);
        assert.ok(await prisma.mediaCleanup.findUnique({where:{objectKey:previous.objectKey}}));
        await stored(previous,png);
        await control("normal");
        await cleaned(prisma,previous.objectKey);
        await stored(avatar,png);
      }
      previous=avatar;
      } finally {await control("normal")}
    }
    const foreign = await prisma.mediaObject.create({data:{tenantId:otherTenant.id,uploaderId:otherUser.id,objectKey:randomUUID(),
      fileName:"a.png",mimeType:"image/png",size:png.length,purpose:"AVATAR"}});
    assert.equal((await fetch(apiBaseUrl+"/users/"+otherUser.id+"/avatar",{headers})).status,404);
    await prisma.mediaObject.delete({where:{id:foreign.id}});
    await control("av-hold");
    const unsafe = await send(Buffer.concat([png,fixture()]));
    try {
      await until("replacement held",async()=> (await control("state")).avPending);
      await download(await get(),png,"image/png");
    } finally {await control("av-normal")}
    const refused=await waitScan(unsafe,apiBaseUrl,session.tokens.accessToken,"INFECTED");
    const rejected=await prisma.mediaObject.findUniqueOrThrow({where:{id:refused}});
    await cleaned(prisma,rejected.objectKey);
    await download(await get(),png,"image/png");
    await stored(previous,png);
    const removed = await fetch(endpoint,{method:"DELETE",headers});
    await cleaned(prisma,previous.objectKey);
    assert.equal((await removed.json()).profile.avatarUrl,null);
    assert.equal((await get()).status,404);
    assert.deepEqual((await keys()),[]);
  });

  const avToken=session.tokens.accessToken;
  const scanRow=id=>prisma.mediaObject.findUniqueOrThrow({where:{id}});
  const denied=async id=>{
    assert.equal((await mediaRequest(id)).status,404);
    assert.equal((await mediaRequest(id,"GET","bytes=0-1")).status,404);
    const bind=await request("/chats/"+chat.id+"/messages",{method:"POST",token:avToken,
      body:{clientMessageId:randomUUID(),kind:"FILE",mediaId:id}});
    assert.equal(bind.status,400);
    // Simulate a pre-upgrade message still linked to an object under quarantine.
    const tenantId=tenant.id;
    const link=await prisma.message.create({data:{tenantId,chatId:chat.id,senderId:user.id,kind:"FILE",mediaId:id}});
    const target=await prisma.chat.create({data:{tenantId,createdById:user.id,title:randomUUID(),type:"GROUP"}});
    try {
      await prisma.chatMember.create({data:{tenantId,chatId:target.id,userId:user.id,role:"OWNER"}});
      const list=await request("/conversations/"+chat.id+"/media",{token:avToken});
      assert.equal(list.status,200);
      assert.ok(!list.body.media.some(item=>item.id===id));
      assert.equal((await mediaRequest(id)).status,404);
      const copy=await request("/chats/"+target.id+"/messages",{method:"POST",token:avToken,
        body:{clientMessageId:randomUUID(),forwardedFromMessageId:link.id,copyMedia:true}});
      assert.equal(copy.status,404);
      assert.equal(await prisma.mediaObject.count({where:{chatId:target.id}}),0);
    } finally {
      await prisma.message.delete({where:{id:link.id}});
      await prisma.chat.delete({where:{id:target.id}});
    }
  };
  const submit=async(bytes=Buffer.from(randomUUID()))=>{
    const accepted=await rawUpload(chat.id,"text/plain",bytes);
    assert.equal(accepted.status,202);
    const payload=await accepted.json();
    const {upload}=payload;
    assert.equal(upload.scanStatus,"PENDING");
    assert.equal(upload.url,undefined);
    return {id:upload.id,payload};
  };
  const scanAudit=id=>prisma.auditLog.findMany({where:{resourceId:id,action:"media.scan"}});
  await t.test("AV blocked verdicts never authorize content, survive unavailable delete and restart",async()=>{
    const rows=[];
    await control("deny-delete");
    try {
      for(const infected of [true,false]){
        await control(infected?"av-hold":"av-large");
        const bytes=Buffer.concat([Buffer.from(randomUUID()),infected?fixture():Buffer.alloc(0)]);
        const {id,payload}=await submit(bytes);
        if(infected){
          await until("real verdict held",async()=> (await control("state")).avPending);
          await denied(id);
          const path="/media/"+id+"/scan-status";
          assert.equal((await request(path,{})).status,401);
          const access=foreignAvToken;
          assert.equal((await request(path,{token:access})).status,404);
          await control("av-normal");
        }
        const result=infected?"INFECTED":"SCAN_FAILED";
        await pollVerdict(payload,apiBaseUrl,avToken,result);
        await denied(id);
        const row=await scanRow(id);
        rows.push(row);
        assert.equal(row.scanAttempts,infected?1:3);
        await stored(row,bytes);
        const audit=await scanAudit(id);
        assert.equal(audit.length,1);
        assert.deepEqual(audit[0].metadata,{result,attempts:row.scanAttempts});
      }
      await control("av-normal");
      await control("restart");
      for(const row of rows) assert.ok(await prisma.mediaCleanup.findUnique({where:{objectKey:row.objectKey}}));
    } finally {await control("normal");await control("av-normal")}
    await Promise.all(rows.map(row=>cleaned(prisma,row.objectKey)));
    for(const row of rows)assert.equal((await scanRow(row.id)).scanStatus,row.scanStatus);
  });

  await t.test("AV lost, invalid, timed out and unavailable responses retry only the same object",async()=>{
    for(const fault of ["drop","bad","slow","off"]){
      await control("av-"+fault);
      const {id,payload}=await submit();
      try {
        await until("persistent retry",async()=>{
          const row=await scanRow(id);
          return row.scanAttempts===1 && !row.scanLease && row.scanStatus==="PENDING";
        },18000);
        assert.equal((await mediaRequest(id)).status,404);
      } finally {await control("av-normal")}
      await pollVerdict(payload,apiBaseUrl,avToken);
      assert.equal((await scanAudit(id)).length,1);
      assert.ok((await scanRow(id)).scanAttempts>1);
      assert.equal((await mediaRequest(id,"DELETE")).status,200);
    }
  });

  await t.test("AV expired lease after API and engine restart, authorization rechecked",async()=>{
    const where={tenantId_chatId_userId:{tenantId:tenant.id,chatId:chat.id,userId:user.id}};
    const member=await prisma.chatMember.findUniqueOrThrow({where});
    await control("av-hold");
    const {id,payload}=await submit();
    try {
      await until("claimed",async()=> (await control("state")).avPending);
      const row=await scanRow(id);
      assert.ok(row.scanLease);
      await prisma.chatMember.update({where,data:{canPost:false}});
      await prisma.mediaObject.update({where:{id},data:{scanLeaseUntil:new Date(Date.now()+120000)}});
      await control("restart");
      await control("av-normal");
      const project=process.env.DCHAT_AV_PROJECT;
      assert.match(project,/^(dc014av\d+|dchat-av)$/);
      execFileSync("docker",["compose","-p",project,"-f",fileURLToPath(new URL("./clamav.yml",import.meta.url)),
        "restart","-t","2","test-av"],{timeout:30000,stdio:"ignore"});
      await until("real signatures after restart",async()=> (await fetch(apiBaseUrl+"/health/ready")).ok,90000);
      assert.equal((await scanRow(id)).scanStatus,"PENDING");
      await prisma.mediaObject.update({where:{id},data:{scanLeaseUntil:new Date(Date.now()-1000)}});
      await pollVerdict(payload,apiBaseUrl,avToken);
      assert.equal((await scanAudit(id)).length,1);
      assert.ok((await scanRow(id)).scanAttempts>1);
      assert.equal((await mediaRequest(id)).status,404);
      assert.equal((await request("/chats/"+chat.id+"/messages",{method:"POST",token:avToken,
        body:{clientMessageId:randomUUID(),kind:"FILE",mediaId:id}})).status,403);
      await prisma.chatMember.delete({where});
      assert.equal((await mediaRequest(id)).status,403);
    } finally {
      await control("av-normal");
      await prisma.chatMember.upsert({where,create:member,update:{canPost:member.canPost}});
    }
    assert.equal((await mediaRequest(id,"DELETE")).status,200);
  });

  await t.test("AV database rollback cannot publish a scanned object without its audit",async()=>{
    await control("av-hold");
    const {id,payload}=await submit();
    try {
      await until("scan before audit", async()=> (await control("state")).avPending);
      await prisma.$executeRaw`ALTER TABLE "AuditLog" ADD CONSTRAINT av_test_failure
        CHECK (action <> 'media.scan') NOT VALID`;
      try {
        await control("av-normal");
        const barrier=await submit();
        await until("worker processed next job",async()=> (await scanRow(barrier.id)).scanAttempts>0);
        const row=await scanRow(id);
        assert.equal(row.scanStatus,"PENDING");
        assert.ok(row.scanLease);
        assert.equal((await scanAudit(id)).length,0);
        assert.equal((await mediaRequest(id)).status,404);
        await mediaRequest(barrier.id,"DELETE");
      } finally {await prisma.$executeRaw`ALTER TABLE "AuditLog" DROP CONSTRAINT av_test_failure`}
      await prisma.mediaObject.update({where:{id},data:{scanLeaseUntil:new Date(0)}});
      await pollVerdict(payload,apiBaseUrl,avToken);
      assert.equal((await scanAudit(id)).length,1);
      assert.equal((await mediaRequest(id,"DELETE")).status,200);
    } finally {await control("av-normal")}
  });

  await t.test("AV late result cannot revive a deleted upload",async()=>{
    await control("av-hold");
    const {id}=await submit();
    try {
      await until("claimed",async()=> (await control("state")).avPending);
      assert.equal((await mediaRequest(id,"DELETE")).status,200);
    } finally {await control("av-normal")}
    const next=await submit();
    await pollVerdict(next.payload,apiBaseUrl,avToken);
    assert.equal((await scanRow(id)).status,"DELETED");
    assert.equal((await scanAudit(id)).length,0);
    assert.equal((await mediaRequest(next.id,"DELETE")).status,200);
  });

  await t.test("current user matches the authenticated identity", async () => {
    const response = await request("/auth/me", {
      token: session.tokens.accessToken,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      id: user.id,
      tenantId: tenant.id,
      email,
      displayName: user.displayName,
      roles: ["OWNER"],
    });
    assert.equal(response.body.passwordHash, undefined);
    assert.equal(response.body.tokens, undefined);
  });

  await t.test("profile returns only the current identity", async () => {
    const anonymous = await request("/profile");
    assert.equal(anonymous.status, 401);

    const response = await request("/profile", {
      token: session.tokens.accessToken,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      id: user.id,
      tenantId: tenant.id,
      email,
      displayName: user.displayName,
      avatarUrl: null,
      roles: ["OWNER"],
      jobTitle: null, bio: null, presenceState: "available", statusEmoji: null,
      statusText: null, statusExpiresAt: null, accentColor: "sapphire", profileBadge: "none",
    });
  });

  await t.test("profile update validates input and writes audit", async () => {
    for (const body of [
      {},
      { displayName: "   " },
      { displayName: "Valid name", avatarUrl: "https://example.test/avatar" },
    ]) {
      const invalid = await request("/profile", {
        method: "PATCH",
        token: session.tokens.accessToken,
        body,
      });
      assert.equal(invalid.status, 400);
    }

    const updated = await request("/profile", {
      method: "PATCH",
      token: session.tokens.accessToken,
      body: { displayName: "  Integration owner updated  " },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.displayName, "Integration owner updated");
    assert.equal(updated.body.tenantId, tenant.id);
    user.displayName = updated.body.displayName;

    const currentUser = await request("/auth/me", {
      token: session.tokens.accessToken,
    });
    assert.equal(currentUser.body.displayName, "Integration owner updated");

    const audit = await prisma.auditLog.findFirst({
      where: {
        tenantId: tenant.id,
        actorId: user.id,
        action: "profile.updated",
        resourceType: "user",
        resourceId: user.id,
      },
      orderBy: { occurredAt: "desc" },
    });
    assert.ok(audit);
    assert.ok(audit.metadata.requestId);
    assert.deepEqual(audit.metadata, { changedFields: ["displayName"], requestId:audit.metadata.requestId });

    const unaffectedUser = await prisma.user.findUniqueOrThrow({
      where: { id: otherUser.id },
    });
    assert.equal(unaffectedUser.displayName, otherUser.displayName);
  });

  await t.test("extended self profile persists, expires and serializes partial writes", async () => {
    const token = session.tokens.accessToken;
    const get = async () => (await request("/profile", { token })).body;
    const patch = body => request("/profile", { method:"PATCH", token, body });
    const where = { tenantId:tenant.id, actorId:user.id, resourceId:user.id, action:"profile.updated" };
    const count = () => prisma.auditLog.count({where});
    const before = await get();
    const read = () => prisma.user.findUniqueOrThrow({where:{id:user.id}});
    const original = await read();
    const sessions = () => prisma.refreshToken.findMany({where:{userId:user.id},orderBy:{id:"asc"}});
    const tokens = await sessions();
    const initial = await count();
    const data = { displayName:"Автор 🌍", jobTitle:"Архитектор", bio:"Привет\n" + marker,
      presenceState:"focus", statusEmoji:"⚡", statusText:"В работе", profileBadge:"trusted",
      accentColor:"emerald", statusExpiresAt:new Date(Date.now()+3600000).toISOString() };
    const result = await patch({...data, bio:"  "+data.bio+"  "});
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, {...before,...data});
    assert.deepEqual(await get(), result.body);
    const audit = await prisma.auditLog.findFirstOrThrow({where,orderBy:{occurredAt:"desc"}});
    assert.ok(audit.metadata.requestId);
    assert.deepEqual(Object.keys(audit.metadata).sort(), ["changedFields","requestId"]);
    assert.deepEqual(audit.metadata.changedFields.sort(), Object.keys(data).sort());
    const saved = await read();
    assert.equal((await patch(data)).status,200);
    for (const invalid of [{profileBadge:"owner"}, {jobTitle:"X".repeat(81)}, {presenceState:"DND"},
      {statusExpiresAt:new Date(0).toISOString()}, {statusExpiresAt:new Date(Date.now()+32*86400000).toISOString()},
      {statusExpiresAt:123}, {statusExpiresAt:{}}, {accentColor:"red"}, {tenantId:otherTenant.id},
      {userId:otherUser.id}, {status:"ACTIVE"}, {email}, {roles:["OWNER"]}, {tokenVersion:0},
      {avatarUrl:null}, {passwordHash:"bad"}, {settings:{}}, {bio:42}]) {
      const bad = await patch({displayName:"Not saved", ...invalid});
      assert.equal(bad.status,400);
      assert.doesNotMatch(JSON.stringify(bad.body), /Not saved|prisma|stack|passwordHash|postgresql/i);
    }
    assert.deepEqual(await read(),saved);
    assert.equal(await count(),initial+1);
    const changes = [{bio:"Другое"}, {presenceState:"away"}, {jobTitle:"Редактор"}];
    for (const response of await Promise.all(changes.map(patch))) assert.equal(response.status,200);
    assert.deepEqual(await get(), Object.assign({},result.body,...changes));
    assert.equal(await count(),initial+4);
    await prisma.user.update({where:{id:user.id}, data:{statusExpiresAt:new Date(0)}});
    const clear = {statusEmoji:null,statusText:null,statusExpiresAt:null};
    assert.deepEqual(await get(), Object.assign({},result.body,...changes,clear));
    assert.deepEqual((await patch({statusText:"Снова"})).body, Object.assign({},result.body,...changes,clear,{statusText:"Снова"}));
    assert.equal((await patch({displayName:before.displayName,jobTitle:"  ",bio:null,presenceState:"available",
      statusText:"",statusExpiresAt:"",accentColor:"sapphire",profileBadge:"none"})).status,200);
    assert.deepEqual(await get(),before);
    const after = await read();
    assert.deepEqual(after,{...original,updatedAt:after.updatedAt});
    assert.deepEqual(await sessions(),tokens);
  });

  await t.test("owner issues and a new member accepts an invitation exactly once", async () => {
    const invitedEmail = `invited-${marker}@example.test`;
    const issueBody = {
      email: invitedEmail,
      displayName: "Integration invited member",
      expiresInHours: 24,
    };
    const anonymous = await request("/invitations", {
      method: "POST",
      body: issueBody,
    });
    assert.equal(anonymous.status, 401);

    const first = await request("/invitations", {
      method: "POST",
      token: session.tokens.accessToken,
      body: issueBody,
    });
    assert.equal(first.status, 201);
    const issued = await request("/invitations", {
      method: "POST",
      token: session.tokens.accessToken,
      body: issueBody,
    });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    assert.equal(issued.body.invitation.email, invitedEmail);
    assert.equal(issued.body.invitation.role, "EMPLOYEE");
    assert.equal(issued.body.invitation.status, "PENDING");
    assert.equal(issued.body.invitation.tenantId, undefined);
    assert.equal(issued.body.invitation.tokenHash, undefined);
    assert.ok(issued.body.invitation.inviteUrl);
    assert.equal(
      (await prisma.invitation.findUniqueOrThrow({
        where: { id: first.body.invitation.id },
      })).status,
      "REVOKED",
    );

    const inviteUrl = new URL(issued.body.invitation.inviteUrl);
    const invitationToken = new URLSearchParams(inviteUrl.hash.slice(1)).get(
      "token",
    );
    assert.ok(invitationToken);
    assert.equal(invitationToken.length, 43);
    const stored = await prisma.invitation.findUniqueOrThrow({
      where: { id: issued.body.invitation.id },
    });
    assert.equal(stored.tenantId, tenant.id);
    assert.equal(stored.invitedById, user.id);
    assert.equal(
      stored.tokenHash,
      createHash("sha256")
        .update(`dchat-invite-v1:${invitationToken}`)
        .digest("hex"),
    );
    assert.notEqual(stored.tokenHash, invitationToken);

    const invitedPassword = `Invitation-${randomUUID()}-password`;
    const clientNonce = `invitation-${randomUUID()}`;
    const acceptBody = {
      token: invitationToken,
      displayName: "Integration accepted member",
      password: invitedPassword,
      clientNonce,
    };
    const acceptIp = `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`;
    const responses = await Promise.all([
      request("/invitations/accept", {
        method: "POST",
        body: acceptBody,
        ip: acceptIp,
      }),
      request("/invitations/accept", {
        method: "POST",
        body: acceptBody,
        ip: acceptIp,
      }),
    ]);
    const acceptanceRequests = await prisma.authRequest.findMany({
      where: { scope: "invitation.accept", tenantId: tenant.id },
    });
    assert.deepEqual(
      responses.map((response) => response.status).sort((a, b) => a - b),
      [200, 201],
      JSON.stringify({
        responses: responses.map((response) => ({
          status: response.status,
          code: response.body.code,
          deduplicated: response.body.deduplicated,
        })),
        acceptanceRequests,
      }),
    );
    const accepted = responses.find((response) => response.status === 201);
    const replayed = responses.find((response) => response.status === 200);
    assert.equal(accepted.body.deduplicated, false);
    assert.equal(replayed.body.deduplicated, true);
    assert.equal(acceptanceRequests.length, 1);
    assert.equal(
      acceptanceRequests[0].nonceHash,
      fingerprint(`invitation-accept-nonce:${clientNonce}`),
    );

    const rejected = await request("/invitations/accept", {
      method: "POST",
      body: { ...acceptBody, clientNonce: `other-${randomUUID()}` },
      ip: acceptIp,
    });
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.code, "INVITATION_NOT_PENDING");
    assert.equal(replayed.body.user.id, accepted.body.user.id);
    assert.deepEqual(accepted.body.user.roles, ["EMPLOYEE"]);
    assert.equal(accepted.body.invitation.status, "ACCEPTED");
    assert.ok(accepted.body.invitation.acceptedAt);
    assert.ok(accepted.body.tokens.accessToken);

    const invitedUser = await prisma.user.findUniqueOrThrow({
      where: {
        tenantId_email: { tenantId: tenant.id, email: invitedEmail },
      },
    });
    assert.equal(invitedUser.id, accepted.body.user.id);
    assert.equal(invitedUser.status, "ACTIVE");
    assert.notEqual(invitedUser.passwordHash, invitedPassword);
    assert.ok(await argon2.verify(invitedUser.passwordHash, invitedPassword));
    assert.equal(
      (await prisma.invitation.findUniqueOrThrow({ where: { id: stored.id } }))
        .acceptedById,
      invitedUser.id,
    );
    const me = await request("/auth/me", {
      token: accepted.body.tokens.accessToken,
    });
    assert.equal(me.status, 200);
    assert.equal(me.body.id, invitedUser.id);

    const memberCannotIssue = await request("/invitations", {
      method: "POST",
      token: accepted.body.tokens.accessToken,
      body: { email: `forbidden-${marker}@example.test` },
    });
    assert.equal(memberCannotIssue.status, 403);

    const changedReplay = await request("/invitations/accept", {
      method: "POST",
      body: { ...acceptBody, displayName: "Changed invitation payload" },
      ip: acceptIp,
    });
    assert.equal(changedReplay.status, 409);
    assert.equal(changedReplay.body.code, "IDEMPOTENCY_KEY_REUSED");
    assert.equal(
      await prisma.authRequest.count({
        where: {
          scope: "invitation.accept",
          tenantId: tenant.id,
          resultUserId: invitedUser.id,
        },
      }),
      1,
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: invitedUser.id,
          action: "invitation.accept",
          resourceId: stored.id,
        },
      }),
      1,
    );
  });

  await t.test("an authenticated existing account accepts an invitation without changes", async () => {
    const existingPassword = `Existing-${randomUUID()}-password`;
    const existingUser = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `existing-member-${marker}@example.test`,
        displayName: "Integration existing member",
        passwordHash: await argon2.hash(existingPassword),
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const acceptIp = `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`;
    const existingLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: tenant.slug,
        email: existingUser.email,
        password: existingPassword,
      },
    });
    assert.equal(existingLogin.status, 200);
    const otherLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: otherTenant.slug,
        email: otherUser.email,
        password,
      },
    });
    assert.equal(otherLogin.status, 200);

    const issued = await request("/invitations", {
      method: "POST",
      token: session.tokens.accessToken,
      body: { email: existingUser.email },
    });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    const invitationToken = new URLSearchParams(
      new URL(issued.body.invitation.inviteUrl).hash.slice(1),
    ).get("token");
    assert.ok(invitationToken);
    const clientNonce = `existing-${randomUUID()}`;
    const acceptBody = {
      token: invitationToken,
      mode: "existing",
      clientNonce,
    };

    const anonymous = await request("/invitations/accept", {
      method: "POST",
      body: acceptBody,
      ip: acceptIp,
    });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.code, "AUTH_REQUIRED");

    const localAttempt = await request("/invitations/accept", {
      method: "POST",
      body: {
        token: invitationToken,
        displayName: "Must not replace existing member",
        password: existingPassword,
        clientNonce: `local-${randomUUID()}`,
      },
      ip: acceptIp,
    });
    assert.equal(localAttempt.status, 409);
    assert.equal(localAttempt.body.code, "INVITATION_ACCOUNT_EXISTS");

    const wrongAccount = await request("/invitations/accept", {
      method: "POST",
      token: otherLogin.body.tokens.accessToken,
      body: { ...acceptBody, clientNonce: `wrong-${randomUUID()}` },
      ip: acceptIp,
    });
    assert.equal(wrongAccount.status, 409);
    assert.equal(wrongAccount.body.code, "INVITATION_ACCOUNT_EXISTS");

    const responses = await Promise.all([
      request("/invitations/accept", {
        method: "POST",
        token: existingLogin.body.tokens.accessToken,
        body: acceptBody,
        ip: acceptIp,
      }),
      request("/invitations/accept", {
        method: "POST",
        token: existingLogin.body.tokens.accessToken,
        body: acceptBody,
        ip: acceptIp,
      }),
    ]);
    assert.deepEqual(
      responses.map((response) => response.status),
      [200, 200],
      JSON.stringify(responses),
    );
    assert.deepEqual(
      responses.map((response) => response.body.deduplicated).sort(),
      [false, true],
    );
    for (const response of responses) {
      assert.equal(response.body.provisioned, false);
      assert.equal(response.body.user.id, existingUser.id);
      assert.equal(response.body.user.displayName, existingUser.displayName);
      assert.ok(response.body.tokens.accessToken);
      assert.equal(response.body.invitation.status, "ACCEPTED");
    }

    const storedInvitation = await prisma.invitation.findUniqueOrThrow({
      where: { id: issued.body.invitation.id },
    });
    assert.equal(storedInvitation.acceptedById, existingUser.id);
    const unchangedUser = await prisma.user.findUniqueOrThrow({
      where: { id: existingUser.id },
    });
    assert.equal(unchangedUser.displayName, existingUser.displayName);
    assert.equal(unchangedUser.passwordHash, existingUser.passwordHash);
    assert.deepEqual(unchangedUser.roles, existingUser.roles);
    assert.equal(
      await prisma.user.count({
        where: { tenantId: tenant.id, email: existingUser.email },
      }),
      1,
    );

    const acceptanceRequests = await prisma.authRequest.findMany({
      where: {
        scope: "invitation.accept",
        tenantId: tenant.id,
        resultUserId: existingUser.id,
      },
    });
    assert.equal(acceptanceRequests.length, 1);
    assert.equal(
      acceptanceRequests[0].nonceHash,
      fingerprint(`invitation-accept-nonce:${clientNonce}`),
    );
    assert.equal(
      acceptanceRequests[0].requestHash,
      fingerprint(
        JSON.stringify([
          "invitation-accept-v2",
          "existing",
          storedInvitation.tokenHash,
          null,
          null,
          existingUser.id,
        ]),
      ),
    );
    const acceptanceAudit = await prisma.auditLog.findMany({
      where: {
        tenantId: tenant.id,
        actorId: existingUser.id,
        action: "invitation.accept",
        resourceId: storedInvitation.id,
      },
    });
    assert.equal(acceptanceAudit.length, 1);
    assert.deepEqual(acceptanceAudit[0].metadata, { method: "existing" });

    const wrongReplay = await request("/invitations/accept", {
      method: "POST",
      token: otherLogin.body.tokens.accessToken,
      body: acceptBody,
      ip: acceptIp,
    });
    assert.equal(wrongReplay.status, 409);
    assert.equal(wrongReplay.body.code, "IDEMPOTENCY_KEY_REUSED");

    const unownedIssue = await request("/invitations", {
      method: "POST",
      token: session.tokens.accessToken,
      body: { email: `unowned-existing-${marker}@example.test` },
    });
    assert.equal(unownedIssue.status, 201);
    const unownedToken = new URLSearchParams(
      new URL(unownedIssue.body.invitation.inviteUrl).hash.slice(1),
    ).get("token");
    assert.ok(unownedToken);
    const mismatch = await request("/invitations/accept", {
      method: "POST",
      token: existingLogin.body.tokens.accessToken,
      body: {
        token: unownedToken,
        mode: "existing",
        clientNonce: `mismatch-${randomUUID()}`,
      },
      ip: acceptIp,
    });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.code, "INVITATION_ACCOUNT_MISMATCH");

    const invalidBearer = await request("/invitations/accept", {
      method: "POST",
      token: "invalid-access-token",
      body: {
        token: invitationToken,
        displayName: "Invalid bearer attempt",
        password: existingPassword,
        clientNonce: `bearer-${randomUUID()}`,
      },
      ip: acceptIp,
    });
    assert.equal(invalidBearer.status, 401);
  });

  await t.test("invitations reject invalid and expired acceptance", async () => {
    const acceptBody = {
      displayName: "Integration invalid invitation",
      password: `Invitation-${randomUUID()}-password`,
      clientNonce: `invalid-${randomUUID()}`,
    };
    const acceptIp = `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`;
    const malformed = await request("/invitations/accept", {
      method: "POST",
      body: { ...acceptBody, token: "invalid" },
      ip: acceptIp,
    });
    assert.equal(malformed.status, 400);
    const missingToken = createHash("sha256")
      .update(`missing-invitation-${marker}`)
      .digest("base64url");
    const missingCredentials = await request("/invitations/accept", {
      method: "POST",
      body: { token: missingToken, clientNonce: acceptBody.clientNonce },
      ip: acceptIp,
    });
    assert.equal(missingCredentials.status, 400);
    const invalidMode = await request("/invitations/accept", {
      method: "POST",
      body: { ...acceptBody, token: missingToken, mode: "unknown" },
      ip: acceptIp,
    });
    assert.equal(invalidMode.status, 400);
    const missing = await request("/invitations/accept", {
      method: "POST",
      body: { ...acceptBody, token: missingToken },
      ip: acceptIp,
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, "INVITATION_NOT_FOUND");

    const invalidExpiry = await request("/invitations", {
      method: "POST",
      token: session.tokens.accessToken,
      body: { email: `expiry-${marker}@example.test`, expiresInHours: 0 },
    });
    assert.equal(invalidExpiry.status, 400);

    const expiredEmail = `expired-${marker}@example.test`;
    const expiredIssue = await request("/invitations", {
      method: "POST",
      token: session.tokens.accessToken,
      body: { email: expiredEmail },
    });
    assert.equal(expiredIssue.status, 201);
    const expiredToken = new URLSearchParams(
      new URL(expiredIssue.body.invitation.inviteUrl).hash.slice(1),
    ).get("token");
    assert.ok(expiredToken);
    await prisma.invitation.update({
      where: { id: expiredIssue.body.invitation.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expired = await request("/invitations/accept", {
      method: "POST",
      body: { ...acceptBody, token: expiredToken },
      ip: acceptIp,
    });
    assert.equal(expired.status, 410);
    assert.equal(expired.body.code, "INVITATION_EXPIRED");
    assert.equal(
      (await prisma.invitation.findUniqueOrThrow({
        where: { id: expiredIssue.body.invitation.id },
      })).status,
      "EXPIRED",
    );

    const racingEmail = `existing-${marker}@example.test`;
    const racingIssue = await request("/invitations", {
      method: "POST",
      token: session.tokens.accessToken,
      body: { email: racingEmail },
    });
    assert.equal(racingIssue.status, 201);
    const racingToken = new URLSearchParams(
      new URL(racingIssue.body.invitation.inviteUrl).hash.slice(1),
    ).get("token");
    assert.ok(racingToken);
    await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: racingEmail,
        displayName: "Racing invited account",
        passwordHash: await argon2.hash(password),
        roles: ["EMPLOYEE"],
        status: "INVITED",
      },
    });
    const accountConflict = await request("/invitations/accept", {
      method: "POST",
      body: { ...acceptBody, token: racingToken },
      ip: acceptIp,
    });
    assert.equal(accountConflict.status, 409);
    assert.equal(accountConflict.body.code, "INVITATION_ACCOUNT_EXISTS");
  });

  await t.test("invitation list is filtered, paginated and tenant scoped", async () => {
    const anonymous = await request("/invitations");
    assert.equal(anonymous.status, 401);

    const memberPassword = `Member-list-${randomUUID()}-password`;
    const member = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `member-list-${marker}@example.test`,
        displayName: "Integration list member",
        passwordHash: await argon2.hash(memberPassword),
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const memberLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: tenant.slug,
        email: member.email,
        password: memberPassword,
      },
    });
    assert.equal(memberLogin.status, 200);
    const memberList = await request("/invitations", {
      token: memberLogin.body.tokens.accessToken,
    });
    assert.equal(memberList.status, 403);
    const memberRevoke = await request(`/invitations/${randomUUID()}`, {
      method: "DELETE",
      token: memberLogin.body.tokens.accessToken,
    });
    assert.equal(memberRevoke.status, 403);

    const otherLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: otherTenant.slug,
        email: otherUser.email,
        password,
      },
    });
    assert.equal(otherLogin.status, 200);
    const otherIssue = await request("/invitations", {
      method: "POST",
      token: otherLogin.body.tokens.accessToken,
      body: { email: `other-list-${marker}@example.test` },
    });
    assert.equal(otherIssue.status, 201);

    const pageMarker = `page-${marker}`;
    for (let index = 0; index < 3; index += 1) {
      const response = await request("/invitations", {
        method: "POST",
        token: session.tokens.accessToken,
        body: {
          email: `${pageMarker}-${index}@example.test`,
          displayName: `Pagination ${index}`,
        },
      });
      assert.equal(response.status, 201);
    }
    const sharedCreatedAt = new Date("2026-11-25T12:00:00.000Z");
    await prisma.invitation.updateMany({
      where: {
        tenantId: tenant.id,
        email: { contains: pageMarker },
      },
      data: { createdAt: sharedCreatedAt },
    });

    const first = await request(
      `/invitations?limit=2&q=${encodeURIComponent(pageMarker)}`,
      { token: session.tokens.accessToken },
    );
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.items.length, 2);
    assert.ok(first.body.nextCursor);
    const second = await request(
      `/invitations?limit=2&q=${encodeURIComponent(pageMarker)}&cursor=${encodeURIComponent(first.body.nextCursor)}`,
      { token: session.tokens.accessToken },
    );
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.items.length, 1);
    assert.equal(second.body.nextCursor, null);

    const combined = [...first.body.items, ...second.body.items];
    assert.equal(new Set(combined.map((item) => item.id)).size, 3);
    const expected = await prisma.invitation.findMany({
      where: { tenantId: tenant.id, email: { contains: pageMarker } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    assert.deepEqual(
      combined.map((item) => item.id),
      expected.map((item) => item.id),
    );
    for (const item of combined) {
      assert.equal(item.invitedByName, user.displayName);
      assert.equal(item.tenantId, undefined);
      assert.equal(item.tokenHash, undefined);
      assert.equal(item.invitedById, undefined);
      assert.equal(item.acceptedById, undefined);
      assert.equal(item.inviteUrl, undefined);
      assert.equal(item.revokedAt, null);
    }

    const otherList = await request(
      `/invitations?q=${encodeURIComponent(pageMarker)}`,
      { token: otherLogin.body.tokens.accessToken },
    );
    assert.equal(otherList.status, 200);
    assert.equal(otherList.body.items.length, 0);
    const all = await request("/invitations?limit=100", {
      token: session.tokens.accessToken,
    });
    assert.equal(all.status, 200);
    assert.ok(!all.body.items.some((item) => item.id === otherIssue.body.invitation.id));
    const crossTenantRevoke = await request(
      `/invitations/${otherIssue.body.invitation.id}`,
      { method: "DELETE", token: session.tokens.accessToken },
    );
    assert.equal(crossTenantRevoke.status, 404);
    assert.equal(
      (await prisma.invitation.findUniqueOrThrow({
        where: { id: otherIssue.body.invitation.id },
      })).status,
      "PENDING",
    );

    const revoked = await request("/invitations?status=REVOKED&limit=100", {
      token: session.tokens.accessToken,
    });
    assert.equal(revoked.status, 200);
    assert.ok(revoked.body.items.length > 0);
    assert.ok(revoked.body.items.every((item) => item.status === "REVOKED"));
    const expired = await request("/invitations?status=EXPIRED&limit=100", {
      token: session.tokens.accessToken,
    });
    assert.equal(expired.status, 200);
    assert.ok(expired.body.items.length > 0);
    assert.ok(expired.body.items.every((item) => item.status === "EXPIRED"));

    for (const path of [
      "/invitations?status=pending",
      "/invitations?limit=0",
      "/invitations?limit=101",
      `/invitations?q=${"x".repeat(101)}`,
      "/invitations?cursor=invalid",
    ]) {
      const response = await request(path, {
        token: session.tokens.accessToken,
      });
      assert.equal(response.status, 400, `${path}: ${JSON.stringify(response.body)}`);
    }
  });

  await t.test("invitation revocation is atomic, audited and disables acceptance", async () => {
    const targetEmail = `revoke-${marker}@example.test`;
    const issued = await request("/invitations", {
      method: "POST",
      token: session.tokens.accessToken,
      body: { email: targetEmail },
    });
    assert.equal(issued.status, 201);
    const invitationId = issued.body.invitation.id;
    const token = new URLSearchParams(
      new URL(issued.body.invitation.inviteUrl).hash.slice(1),
    ).get("token");
    assert.ok(token);

    const anonymous = await request(`/invitations/${invitationId}`, {
      method: "DELETE",
    });
    assert.equal(anonymous.status, 401);
    const malformed = await request("/invitations/not-a-uuid", {
      method: "DELETE",
      token: session.tokens.accessToken,
    });
    assert.equal(malformed.status, 400);

    const responses = await Promise.all([
      request(`/invitations/${invitationId}`, {
        method: "DELETE",
        token: session.tokens.accessToken,
      }),
      request(`/invitations/${invitationId}`, {
        method: "DELETE",
        token: session.tokens.accessToken,
      }),
    ]);
    assert.deepEqual(
      responses.map((response) => response.status).sort((a, b) => a - b),
      [200, 409],
      JSON.stringify(responses),
    );
    const success = responses.find((response) => response.status === 200);
    const conflict = responses.find((response) => response.status === 409);
    assert.equal(success.body.invitation.id, invitationId);
    assert.equal(success.body.invitation.status, "REVOKED");
    assert.ok(success.body.invitation.revokedAt);
    assert.equal(success.body.invitation.invitedByName, user.displayName);
    assert.equal(success.body.invitation.tokenHash, undefined);
    assert.equal(conflict.body.code, "INVITATION_NOT_PENDING");
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: user.id,
          action: "invitation.revoke",
          resourceId: invitationId,
        },
      }),
      1,
    );

    const repeated = await request(`/invitations/${invitationId}`, {
      method: "DELETE",
      token: session.tokens.accessToken,
    });
    assert.equal(repeated.status, 409);
    const accepted = await request("/invitations/accept", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        token,
        displayName: "Revoked invitation user",
        password: `Revoked-${randomUUID()}-password`,
        clientNonce: `revoked-${randomUUID()}`,
      },
    });
    assert.equal(accepted.status, 409);
    assert.equal(accepted.body.code, "INVITATION_NOT_PENDING");
    assert.equal(
      await prisma.user.count({
        where: { tenantId: tenant.id, email: targetEmail },
      }),
      0,
    );

    const acceptedInvitation = await prisma.invitation.findFirstOrThrow({
      where: { tenantId: tenant.id, status: "ACCEPTED" },
      select: { id: true },
    });
    const revokeAccepted = await request(
      `/invitations/${acceptedInvitation.id}`,
      { method: "DELETE", token: session.tokens.accessToken },
    );
    assert.equal(revokeAccepted.status, 409);

    const listed = await request(
      `/invitations?status=REVOKED&q=${encodeURIComponent(targetEmail)}`,
      { token: session.tokens.accessToken },
    );
    assert.equal(listed.status, 200);
    assert.equal(listed.body.items.length, 1);
    assert.equal(listed.body.items[0].id, invitationId);
    assert.ok(listed.body.items[0].revokedAt);
  });

  await t.test("chat list is scoped to the authenticated tenant", async () => {
    const response = await request("/chats/page?limit=10", {
      token: session.tokens.accessToken,
    });
    assert.equal(response.status, 200);
    const found = response.body.items.find((item) => item.id === chat.id);
    assert.ok(found);
    assert.equal(found.tenantId, tenant.id);
    assert.equal(found.participantCount, 1);
  });

  await t.test("chat detail preserves member and tenant access", async () => {
    const own = await request(`/chats/${chat.id}`, {
      token: session.tokens.accessToken,
    });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.equal(own.body.id, chat.id);
    assert.equal(own.body.tenantId, tenant.id);
    assert.equal(own.body.participantCount, 1);

    const otherLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: otherTenant.slug,
        email: otherUser.email,
        password,
      },
    });
    assert.equal(otherLogin.status, 200);
    const foreign = await request(`/chats/${chat.id}`, {
      token: otherLogin.body.tokens.accessToken,
    });
    assert.equal(foreign.status, 403);
    const reverseForeign = await request(`/chats/${otherChat.id}`, {
      token: session.tokens.accessToken,
    });
    assert.equal(reverseForeign.status, 403);
    const anonymous = await request(`/chats/${chat.id}`);
    assert.equal(anonymous.status, 401);
    const malformed = await request("/chats/not-a-uuid", {
      token: session.tokens.accessToken,
    });
    assert.equal(malformed.status, 400);
  });

  await t.test("group chat creation is atomic, tenant scoped and idempotent", async () => {
    const create = (body, token = session.tokens.accessToken) =>
      request("/chats", { method: "POST", token, body });
    const anonymous = await request("/chats", {
      method: "POST",
      body: {
        clientNonce: `anonymous-${randomUUID()}`,
        type: "GROUP",
        title: "Anonymous group",
      },
    });
    assert.equal(anonymous.status, 401);

    for (const body of [
      {},
      { clientNonce: `type-${randomUUID()}`, type: "DIRECT", title: "Direct" },
      { clientNonce: `type-${randomUUID()}`, type: "CLIENT", scope: "INTERNAL", title: "Client" },
      { clientNonce: `title-${randomUUID()}`, type: "GROUP", title: "x" },
      {
        clientNonce: `title-${randomUUID()}`,
        type: "GROUP",
        title: "Invalid\u0001title",
      },
      { clientNonce: "bad nonce", type: "GROUP", title: "Invalid nonce" },
      {
        clientNonce: `members-${randomUUID()}`,
        type: "GROUP",
        title: "Invalid members",
        memberIds: "not-an-array",
      },
      {
        clientNonce: `members-${randomUUID()}`,
        type: "GROUP",
        title: "Invalid member UUID",
        memberIds: ["not-a-uuid"],
      },
      {
        clientNonce: `members-${randomUUID()}`,
        type: "GROUP",
        title: "Too many members",
        memberIds: Array.from({ length: 21 }, () => randomUUID()),
      },
    ]) {
      const response = await create(body);
      assert.equal(response.status, 400, JSON.stringify(response.body));
    }

    const memberPassword = `Group-member-${randomUUID()}-password`;
    const member = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `group-creator-${marker}@example.test`,
        displayName: "Integration group member",
        passwordHash: await argon2.hash(memberPassword),
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const invited = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `group-invited-${marker}@example.test`,
        displayName: "Integration inactive participant",
        passwordHash: user.passwordHash,
        roles: ["EMPLOYEE"],
        status: "INVITED",
      },
    });
    for (const participantId of [otherUser.id, invited.id]) {
      const clientNonce = `invalid-participant-${randomUUID()}`;
      const outboxBefore = await prisma.outboxEvent.count({
        where: { tenantId: tenant.id, aggregateType: "chat" },
      });
      const auditBefore = await prisma.auditLog.count({
        where: { tenantId: tenant.id, action: "chat.create" },
      });
      const response = await create({
        clientNonce,
        type: "GROUP",
        title: "Invalid participant group",
        memberIds: [member.id, participantId],
      });
      assert.equal(response.status, 400, JSON.stringify(response.body));
      assert.equal(response.body.code, "INVALID_PARTICIPANTS");
      assert.equal(
        await prisma.chat.count({
          where: {
            tenantId: tenant.id,
            createdById: user.id,
            clientNonce,
          },
        }),
        0,
      );
      assert.equal(
        await prisma.outboxEvent.count({
          where: { tenantId: tenant.id, aggregateType: "chat" },
        }),
        outboxBefore,
      );
      assert.equal(
        await prisma.auditLog.count({
          where: { tenantId: tenant.id, action: "chat.create" },
        }),
        auditBefore,
      );
    }

    const body = {
      clientNonce: `group-${randomUUID()}`,
      type: "GROUP",
      title: "  Integration created group  ",
      memberIds: [member.id, member.id, user.id],
    };
    const responses = await Promise.all([
      create(body),
      create(body),
      create(body),
      create(body),
    ]);
    assert.deepEqual(
      responses.map((response) => response.status).sort((a, b) => a - b),
      [200, 200, 200, 201],
      JSON.stringify(responses),
    );
    const created = responses.find((response) => response.status === 201);
    assert.equal(created.body.deduplicated, false);
    assert.equal(created.body.chat.type, "GROUP");
    assert.equal(created.body.chat.scope, "INTERNAL");
    assert.equal(created.body.chat.title, "Integration created group");
    assert.equal(created.body.chat.participantCount, 2);
    assert.equal(created.body.chat.participantsTruncated, false);
    assert.equal(created.body.chat.lastMessage, null);
    assert.equal(created.body.chat.unreadCount, 0);
    assert.equal(created.body.chat.clientNonce, undefined);
    assert.equal(created.body.chat.clientRequestHash, undefined);
    const chatId = created.body.chat.id;
    for (const response of responses) {
      assert.equal(response.body.chat.id, chatId);
    }
    assert.equal(
      responses.filter((response) => response.body.deduplicated).length,
      3,
    );
    const ownerParticipant = created.body.chat.participants.find(
      (participant) => participant.userId === user.id,
    );
    const memberParticipant = created.body.chat.participants.find(
      (participant) => participant.userId === member.id,
    );
    assert.equal(ownerParticipant.role, "OWNER");
    assert.equal(memberParticipant.role, "MEMBER");

    const stored = await prisma.chat.findUniqueOrThrow({
      where: {
        tenantId_createdById_clientNonce: {
          tenantId: tenant.id,
          createdById: user.id,
          clientNonce: body.clientNonce,
        },
      },
    });
    assert.equal(stored.id, chatId);
    assert.equal(
      stored.clientRequestHash,
      createHash("sha256")
        .update(
          JSON.stringify(["chat-create-v1", "GROUP", "Integration created group", [member.id]]),
          "utf8",
        )
        .digest("hex"),
    );
    assert.equal(
      await prisma.chatMember.count({
        where: { tenantId: tenant.id, chatId },
      }),
      2,
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: user.id,
          action: "chat.create",
          resourceId: chatId,
        },
      }),
      1,
    );
    assert.equal(
      await prisma.outboxEvent.count({
        where: {
          tenantId: tenant.id,
          aggregateType: "chat",
          aggregateId: chatId,
          eventType: "chat.created.v1",
        },
      }),
      1,
    );

    const otherLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: otherTenant.slug,
        email: otherUser.email,
        password,
      },
    });
    assert.equal(otherLogin.status, 200);
    const otherChats = await request("/chats/page?limit=100", {
      token: otherLogin.body.tokens.accessToken,
    });
    assert.equal(otherChats.status, 200);
    assert.equal(
      otherChats.body.items.some((item) => item.id === chatId),
      false,
    );

    const memberLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: tenant.slug,
        email: member.email,
        password: memberPassword,
      },
    });
    assert.equal(memberLogin.status, 200);
    const memberChats = await request("/chats/page?limit=100", {
      token: memberLogin.body.tokens.accessToken,
    });
    assert.equal(memberChats.status, 200);
    assert.ok(memberChats.body.items.some((item) => item.id === chatId));

    const sent = await request(`/chats/${chatId}/messages`, {
      method: "POST",
      token: memberLogin.body.tokens.accessToken,
      body: {
        clientMessageId: randomUUID(),
        text: "Message after group creation",
      },
    });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const replay = await create(body);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.deduplicated, true);
    assert.equal(replay.body.chat.id, chatId);
    assert.equal(replay.body.chat.lastMessage.id, sent.body.id);
    assert.equal(replay.body.chat.unreadCount, 1);
    assert.equal(replay.body.chat.participantCount, 2);
    assert.equal(
      await prisma.outboxEvent.count({
        where: {
          tenantId: tenant.id,
          aggregateType: "chat",
          aggregateId: chatId,
          eventType: "chat.created.v1",
        },
      }),
      1,
    );

    const changed = await create({ ...body, title: "Changed group payload" });
    assert.equal(changed.status, 409);
    assert.equal(changed.body.code, "IDEMPOTENCY_CONFLICT");
    assert.equal(
      await prisma.chat.count({
        where: {
          tenantId: tenant.id,
          createdById: user.id,
          clientNonce: body.clientNonce,
        },
      }),
      1,
    );

    const employeeCreated = await create(
      {
        clientNonce: `employee-group-${randomUUID()}`,
        type: "GROUP",
        title: "Employee empty group",
      },
      memberLogin.body.tokens.accessToken,
    );
    assert.equal(employeeCreated.status, 201, JSON.stringify(employeeCreated.body));
    assert.equal(employeeCreated.body.chat.participantCount, 1);
    assert.equal(employeeCreated.body.chat.participants[0].userId, member.id);
    assert.equal(employeeCreated.body.chat.participants[0].role, "OWNER");
  });

  await t.test("direct chat creation is pair deduplicated and tenant scoped", async () => {
    const create = (body, token = session.tokens.accessToken) =>
      request("/chats", { method: "POST", token, body });
    const directPassword = `Direct-${randomUUID()}-password`;
    const passwordHash = await argon2.hash(directPassword);
    const first = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `direct-first-${marker}@example.test`,
        displayName: `Direct first ${marker.slice(0, 8)}`,
        passwordHash,
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const second = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `direct-second-${marker}@example.test`,
        displayName: `Direct second ${marker.slice(8, 16)}`,
        passwordHash,
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const legacyContact = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `direct-legacy-${marker}@example.test`,
        displayName: `Direct legacy ${marker.slice(16, 24)}`,
        passwordHash,
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const inactive = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `direct-inactive-${marker}@example.test`,
        displayName: "Direct inactive participant",
        passwordHash: user.passwordHash,
        roles: ["EMPLOYEE"],
        status: "INVITED",
      },
    });

    const invalidBodies = [
      {
        clientNonce: `direct-empty-${randomUUID()}`,
        type: "DIRECT",
        title: first.displayName,
        memberIds: [],
      },
      {
        clientNonce: `direct-self-${randomUUID()}`,
        type: "DIRECT",
        title: user.displayName,
        memberIds: [user.id],
      },
      {
        clientNonce: `direct-multiple-${randomUUID()}`,
        type: "DIRECT",
        title: "Invalid direct participants",
        memberIds: [first.id, second.id],
      },
      {
        clientNonce: `direct-foreign-${randomUUID()}`,
        type: "DIRECT",
        title: otherUser.displayName,
        memberIds: [otherUser.id],
      },
      {
        clientNonce: `direct-inactive-${randomUUID()}`,
        type: "DIRECT",
        title: inactive.displayName,
        memberIds: [inactive.id],
      },
    ];
    for (const body of invalidBodies) {
      const response = await create(body);
      assert.equal(response.status, 400, JSON.stringify(response.body));
      assert.equal(response.body.code, "INVALID_PARTICIPANTS");
    }
    assert.equal(
      await prisma.chat.count({
        where: {
          tenantId: tenant.id,
          createdById: user.id,
          clientNonce: { in: invalidBodies.map((body) => body.clientNonce) },
        },
      }),
      0,
    );

    const body = {
      clientNonce: `direct-${randomUUID()}`,
      type: "DIRECT",
      title: `  ${first.displayName}  `,
      memberIds: [first.id, first.id, user.id],
    };
    const responses = await Promise.all([
      create(body),
      create(body),
      create(body),
      create(body),
    ]);
    assert.deepEqual(
      responses.map((response) => response.status).sort((a, b) => a - b),
      [200, 200, 200, 201],
      JSON.stringify(responses),
    );
    const created = responses.find((response) => response.status === 201);
    const directId = created.body.chat.id;
    assert.equal(created.body.deduplicated, false);
    assert.equal(created.body.chat.type, "DIRECT");
    assert.equal(created.body.chat.scope, "INTERNAL");
    assert.equal(created.body.chat.title, first.displayName);
    assert.equal(created.body.chat.participantCount, 2);
    assert.equal(created.body.chat.lastMessage, null);
    assert.equal(created.body.chat.directKey, undefined);
    assert.equal(created.body.chat.clientNonce, undefined);
    assert.equal(created.body.chat.clientRequestHash, undefined);
    for (const response of responses) {
      assert.equal(response.body.chat.id, directId);
    }

    const expectedDirectKey = createHash("sha256")
      .update(
        JSON.stringify([
          "chat-direct-v1",
          ...[user.id, first.id].sort(),
        ]),
        "utf8",
      )
      .digest("hex");
    const stored = await prisma.chat.findUniqueOrThrow({
      where: { id: directId },
    });
    assert.equal(stored.directKey, expectedDirectKey);
    assert.equal(
      await prisma.chatMember.count({
        where: { tenantId: tenant.id, chatId: directId },
      }),
      2,
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          action: "chat.create",
          resourceId: directId,
        },
      }),
      1,
    );
    assert.equal(
      await prisma.outboxEvent.count({
        where: {
          tenantId: tenant.id,
          aggregateType: "chat",
          aggregateId: directId,
          eventType: "chat.created.v1",
        },
      }),
      1,
    );

    const changed = await create({ ...body, title: "Changed direct payload" });
    assert.equal(changed.status, 409);
    assert.equal(changed.body.code, "IDEMPOTENCY_CONFLICT");
    const samePair = await create({
      clientNonce: `direct-same-pair-${randomUUID()}`,
      type: "DIRECT",
      title: "Another direct title",
      memberIds: [first.id],
    });
    assert.equal(samePair.status, 200, JSON.stringify(samePair.body));
    assert.equal(samePair.body.deduplicated, true);
    assert.equal(samePair.body.chat.id, directId);

    const firstLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: tenant.slug,
        email: first.email,
        password: directPassword,
      },
    });
    assert.equal(firstLogin.status, 200);
    const reverse = await create(
      {
        clientNonce: `direct-reverse-${randomUUID()}`,
        type: "DIRECT",
        title: user.displayName,
        memberIds: [user.id],
      },
      firstLogin.body.tokens.accessToken,
    );
    assert.equal(reverse.status, 200, JSON.stringify(reverse.body));
    assert.equal(reverse.body.deduplicated, true);
    assert.equal(reverse.body.chat.id, directId);

    const sent = await request(`/chats/${directId}/messages`, {
      method: "POST",
      token: firstLogin.body.tokens.accessToken,
      body: {
        clientMessageId: randomUUID(),
        text: `Direct message ${randomUUID()}`,
      },
    });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const replay = await create(body);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.chat.id, directId);
    assert.equal(replay.body.chat.lastMessage.id, sent.body.id);
    assert.equal(replay.body.chat.unreadCount, 1);
    assert.equal(
      await prisma.outboxEvent.count({
        where: {
          tenantId: tenant.id,
          aggregateType: "chat",
          aggregateId: directId,
          eventType: "chat.created.v1",
        },
      }),
      1,
    );

    const concurrentBodies = Array.from({ length: 6 }, (_, index) => ({
      clientNonce: `direct-concurrent-${index}-${randomUUID()}`,
      type: "DIRECT",
      title: second.displayName,
      memberIds: [second.id],
    }));
    const concurrent = await Promise.all(
      concurrentBodies.map((concurrentBody) => create(concurrentBody)),
    );
    assert.deepEqual(
      concurrent.map((response) => response.status).sort((a, b) => a - b),
      [200, 200, 200, 200, 200, 201],
      JSON.stringify(concurrent),
    );
    const concurrentId = concurrent.find(
      (response) => response.status === 201,
    ).body.chat.id;
    for (const response of concurrent) {
      assert.equal(response.body.chat.id, concurrentId);
    }
    const concurrentDirectKey = createHash("sha256")
      .update(
        JSON.stringify([
          "chat-direct-v1",
          ...[user.id, second.id].sort(),
        ]),
        "utf8",
      )
      .digest("hex");
    assert.equal(
      await prisma.chat.count({
        where: { tenantId: tenant.id, directKey: concurrentDirectKey },
      }),
      1,
    );
    assert.equal(
      await prisma.chatMember.count({
        where: { tenantId: tenant.id, chatId: concurrentId },
      }),
      2,
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          action: "chat.create",
          resourceId: concurrentId,
        },
      }),
      1,
    );
    assert.equal(
      await prisma.outboxEvent.count({
        where: {
          tenantId: tenant.id,
          aggregateType: "chat",
          aggregateId: concurrentId,
          eventType: "chat.created.v1",
        },
      }),
      1,
    );

    const legacy = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "DIRECT",
        title: legacyContact.displayName,
        directKey: null,
      },
    });
    await prisma.chatMember.createMany({
      data: [user.id, legacyContact.id].map((userId, index) => ({
        tenantId: tenant.id,
        chatId: legacy.id,
        userId,
        role: index === 0 ? "OWNER" : "MEMBER",
      })),
    });
    const legacyReplay = await create({
      clientNonce: `direct-legacy-${randomUUID()}`,
      type: "DIRECT",
      title: "Legacy direct with another title",
      memberIds: [legacyContact.id],
    });
    assert.equal(legacyReplay.status, 200, JSON.stringify(legacyReplay.body));
    assert.equal(legacyReplay.body.deduplicated, true);
    assert.equal(legacyReplay.body.chat.id, legacy.id);
    assert.equal(
      await prisma.outboxEvent.count({
        where: {
          tenantId: tenant.id,
          aggregateType: "chat",
          aggregateId: legacy.id,
          eventType: "chat.created.v1",
        },
      }),
      0,
    );

    const otherLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: otherTenant.slug,
        email: otherUser.email,
        password,
      },
    });
    assert.equal(otherLogin.status, 200);
    const otherChats = await request("/chats/page?limit=100", {
      token: otherLogin.body.tokens.accessToken,
    });
    assert.equal(otherChats.status, 200);
    for (const id of [directId, concurrentId, legacy.id]) {
      assert.equal(
        otherChats.body.items.some((item) => item.id === id),
        false,
      );
    }
  });

  await t.test("channel creation enforces roles and read-only members", async () => {
    const create = (body, token = session.tokens.accessToken) =>
      request("/chats", { method: "POST", token, body });
    const login = async (account, accountPassword) => {
      const response = await request("/auth/login", {
        method: "POST",
        ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
        body: {
          organizationSlug: tenant.slug,
          email: account.email,
          password: accountPassword,
        },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body.tokens.accessToken;
    };
    const memberPassword = `Channel-member-${randomUUID()}-password`;
    const member = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `channel-member-${marker}@example.test`,
        displayName: `Channel reader ${randomUUID()}`,
        passwordHash: await argon2.hash(memberPassword),
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const adminPassword = `Channel-admin-${randomUUID()}-password`;
    const admin = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `channel-admin-${marker}@example.test`,
        displayName: `Channel administrator ${randomUUID()}`,
        passwordHash: await argon2.hash(adminPassword),
        roles: ["ADMIN"],
        status: "ACTIVE",
      },
    });
    const inactive = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `channel-inactive-${marker}@example.test`,
        displayName: "Inactive channel participant",
        passwordHash: await argon2.hash(`Channel-inactive-${randomUUID()}`),
        roles: ["EMPLOYEE"],
        status: "SUSPENDED",
      },
    });
    const memberToken = await login(member, memberPassword);
    const adminToken = await login(admin, adminPassword);
    const auditBefore = await prisma.auditLog.count({
      where: { tenantId: tenant.id, action: "chat.create" },
    });
    const outboxBefore = await prisma.outboxEvent.count({
      where: { tenantId: tenant.id, aggregateType: "chat" },
    });

    const forbidden = await create(
      {
        clientNonce: `channel-forbidden-${randomUUID()}`,
        type: "CHANNEL",
        title: `Forbidden channel ${randomUUID()}`,
        memberIds: [],
      },
      memberToken,
    );
    assert.equal(forbidden.status, 403, JSON.stringify(forbidden.body));
    assert.equal(forbidden.body.code, "ROLE_FORBIDDEN");
    for (const participantId of [otherUser.id, inactive.id]) {
      const invalid = await create({
        clientNonce: `channel-invalid-${randomUUID()}`,
        type: "CHANNEL",
        title: `Invalid channel ${randomUUID()}`,
        memberIds: [participantId],
      });
      assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
      assert.equal(invalid.body.code, "INVALID_PARTICIPANTS");
    }
    assert.equal(
      await prisma.auditLog.count({
        where: { tenantId: tenant.id, action: "chat.create" },
      }),
      auditBefore,
    );
    assert.equal(
      await prisma.outboxEvent.count({
        where: { tenantId: tenant.id, aggregateType: "chat" },
      }),
      outboxBefore,
    );

    const body = {
      clientNonce: `channel-create-${randomUUID()}`,
      type: "CHANNEL",
      title: `  Channel ${randomUUID()}  `,
      memberIds: [member.id, admin.id],
    };
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => create(body)),
    );
    assert.equal(responses.filter((response) => response.status === 201).length, 1);
    assert.equal(responses.filter((response) => response.status === 200).length, 3);
    assert.equal(
      responses.filter((response) => response.body.deduplicated).length,
      3,
    );
    const created = responses.find((response) => response.status === 201);
    const channelId = created.body.chat.id;
    for (const response of responses) {
      assert.equal(response.body.chat.id, channelId);
    }
    assert.equal(created.body.chat.type, "CHANNEL");
    assert.equal(created.body.chat.scope, "INTERNAL");
    assert.equal(created.body.chat.title, body.title.trim());
    assert.equal(created.body.chat.participantCount, 3);
    assert.equal(created.body.chat.clientNonce, undefined);
    assert.equal(created.body.chat.clientRequestHash, undefined);
    const ownerParticipant = created.body.chat.participants.find(
      (participant) => participant.userId === user.id,
    );
    assert.equal(ownerParticipant.role, "OWNER");
    assert.equal(ownerParticipant.canPost, true);
    for (const participantId of [member.id, admin.id]) {
      const participant = created.body.chat.participants.find(
        (item) => item.userId === participantId,
      );
      assert.equal(participant.role, "MEMBER");
      assert.equal(participant.canPost, false);
    }
    assert.equal(
      await prisma.chatMember.count({
        where: { tenantId: tenant.id, chatId: channelId, canPost: false },
      }),
      2,
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: user.id,
          action: "chat.create",
          resourceId: channelId,
        },
      }),
      1,
    );
    assert.equal(
      await prisma.outboxEvent.count({
        where: {
          tenantId: tenant.id,
          aggregateType: "chat",
          aggregateId: channelId,
          eventType: "chat.created.v1",
        },
      }),
      1,
    );

    const forbiddenReplay = await create(body, memberToken);
    assert.equal(forbiddenReplay.status, 403);
    assert.equal(forbiddenReplay.body.code, "ROLE_FORBIDDEN");
    const changedReplay = await create({ ...body, title: "Changed channel" });
    assert.equal(changedReplay.status, 409);
    assert.equal(changedReplay.body.code, "IDEMPOTENCY_CONFLICT");

    const memberChats = await request("/chats/page?limit=100", {
      token: memberToken,
    });
    assert.equal(memberChats.status, 200);
    assert.ok(memberChats.body.items.some((item) => item.id === channelId));
    const memberMessages = await request(`/chats/${channelId}/messages`, {
      token: memberToken,
    });
    assert.equal(memberMessages.status, 200);
    assert.equal(memberMessages.body.items.length, 0);
    const memberPost = await request(`/chats/${channelId}/messages`, {
      method: "POST",
      token: memberToken,
      body: {
        clientMessageId: randomUUID(),
        text: `Forbidden channel post ${randomUUID()}`,
      },
    });
    assert.equal(memberPost.status, 403, JSON.stringify(memberPost.body));
    assert.equal(memberPost.body.code, "POSTING_DISABLED");
    assert.equal(
      await prisma.message.count({
        where: { tenantId: tenant.id, chatId: channelId },
      }),
      0,
    );
    const ownerPost = await request(`/chats/${channelId}/messages`, {
      method: "POST",
      token: session.tokens.accessToken,
      body: {
        clientMessageId: randomUUID(),
        text: `Channel announcement ${randomUUID()}`,
      },
    });
    assert.equal(ownerPost.status, 201, JSON.stringify(ownerPost.body));
    const readableMessages = await request(`/chats/${channelId}/messages`, {
      token: memberToken,
    });
    assert.equal(readableMessages.status, 200);
    assert.equal(readableMessages.body.items[0].id, ownerPost.body.id);

    const replay = await create(body);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.deduplicated, true);
    assert.equal(replay.body.chat.id, channelId);
    assert.equal(replay.body.chat.lastMessage.id, ownerPost.body.id);
    const secondChannel = await create({
      ...body,
      clientNonce: `channel-create-${randomUUID()}`,
    });
    assert.equal(secondChannel.status, 201, JSON.stringify(secondChannel.body));
    assert.notEqual(secondChannel.body.chat.id, channelId);

    const adminCreated = await create(
      {
        clientNonce: `channel-admin-${randomUUID()}`,
        type: "CHANNEL",
        title: `Admin channel ${randomUUID()}`,
        memberIds: [],
      },
      adminToken,
    );
    assert.equal(adminCreated.status, 201, JSON.stringify(adminCreated.body));
    assert.equal(adminCreated.body.chat.participantCount, 1);
    assert.equal(adminCreated.body.chat.participants[0].userId, admin.id);
    assert.equal(adminCreated.body.chat.participants[0].role, "OWNER");
    assert.equal(adminCreated.body.chat.participants[0].canPost, true);
  });

  await t.test("chat participant management enforces RBAC, tenant isolation and idempotency", async () => {
    const login = async (account, accountPassword) => {
      const response = await request("/auth/login", {
        method: "POST",
        ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
        body: {
          organizationSlug: tenant.slug,
          email: account.email,
          password: accountPassword,
        },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body.tokens.accessToken;
    };
    const createAccount = async (label, status = "ACTIVE") => {
      const accountPassword = `${label}-${randomUUID()}-password`;
      const account = await prisma.user.create({
        data: {
          tenantId: tenant.id,
          email: `${label}-${randomUUID()}@example.test`,
          displayName: `${label} ${randomUUID()}`,
          passwordHash: await argon2.hash(accountPassword),
          roles: ["EMPLOYEE"],
          status,
        },
      });
      return { account, accountPassword };
    };

    const memberFixture = await createAccount("managed-member");
    const adminFixture = await createAccount("managed-chat-admin");
    const targetFixture = await createAccount("managed-target");
    const inactive = (await createAccount("managed-inactive", "SUSPENDED")).account;
    const memberToken = await login(memberFixture.account, memberFixture.accountPassword);
    const adminToken = await login(adminFixture.account, adminFixture.accountPassword);
    const targetToken = await login(targetFixture.account, targetFixture.accountPassword);
    const otherLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: otherTenant.slug,
        email: otherUser.email,
        password,
      },
    });
    assert.equal(otherLogin.status, 200);

    const groupResponse = await request("/chats", {
      method: "POST",
      token: session.tokens.accessToken,
      body: {
        clientNonce: `managed-group-${randomUUID()}`,
        type: "GROUP",
        title: `Managed group ${randomUUID()}`,
        memberIds: [memberFixture.account.id, adminFixture.account.id],
      },
    });
    assert.equal(groupResponse.status, 201, JSON.stringify(groupResponse.body));
    const groupId = groupResponse.body.chat.id;
    await prisma.chatMember.update({
      where: {
        tenantId_chatId_userId: {
          tenantId: tenant.id,
          chatId: groupId,
          userId: adminFixture.account.id,
        },
      },
      data: { role: "ADMIN" },
    });
    const add = (body, token = session.tokens.accessToken, id = groupId) =>
      request(`/chats/${id}/members`, { method: "POST", token, body });
    const remove = (userId, token = session.tokens.accessToken, id = groupId) =>
      request(`/chats/${id}/members/${userId}`, { method: "DELETE", token });

    const anonymous = await add({ userId: targetFixture.account.id }, null);
    assert.equal(anonymous.status, 401);
    const malformed = await add({ userId: "not-a-uuid" });
    assert.equal(malformed.status, 400);
    const crossTenant = await add(
      { userId: targetFixture.account.id },
      otherLogin.body.tokens.accessToken,
    );
    assert.equal(crossTenant.status, 403);
    const forbiddenAdd = await add(
      { userId: targetFixture.account.id },
      memberToken,
    );
    assert.equal(forbiddenAdd.status, 403);
    assert.equal(forbiddenAdd.body.code, "MEMBERSHIP_FORBIDDEN");
    for (const userId of [otherUser.id, inactive.id]) {
      const unavailable = await add({ userId });
      assert.equal(unavailable.status, 404, JSON.stringify(unavailable.body));
      assert.equal(unavailable.body.code, "USER_NOT_FOUND");
    }
    const self = await add({ userId: user.id });
    assert.equal(self.status, 409);
    assert.equal(self.body.code, "MEMBER_ALREADY_EXISTS");

    const directResponse = await request("/chats", {
      method: "POST",
      token: session.tokens.accessToken,
      body: {
        clientNonce: `managed-direct-${randomUUID()}`,
        type: "DIRECT",
        title: memberFixture.account.displayName,
        memberIds: [memberFixture.account.id],
      },
    });
    assert.equal(directResponse.status, 201, JSON.stringify(directResponse.body));
    const directAdd = await add(
      { userId: targetFixture.account.id },
      session.tokens.accessToken,
      directResponse.body.chat.id,
    );
    assert.equal(directAdd.status, 409);
    assert.equal(directAdd.body.code, "DIRECT_MEMBERSHIP_FIXED");

    const external = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        scope: "EXTERNAL",
        title: `Unsupported external group ${randomUUID()}`,
      },
    });
    await prisma.chatMember.create({
      data: {
        tenantId: tenant.id,
        chatId: external.id,
        userId: user.id,
        role: "OWNER",
      },
    });
    const externalAdd = await add(
      { userId: targetFixture.account.id },
      session.tokens.accessToken,
      external.id,
    );
    assert.equal(externalAdd.status, 409);
    assert.equal(externalAdd.body.code, "CHAT_MEMBERSHIP_UNSUPPORTED");
    assert.equal(
      await prisma.auditLog.count({
        where: { tenantId: tenant.id, action: "chat.member.add" },
      }),
      0,
    );

    const outboxBeforeAdd = await prisma.outboxEvent.count({
      where: { tenantId: tenant.id },
    });
    const additions = await Promise.all(
      Array.from({ length: 4 }, () => add({ userId: targetFixture.account.id })),
    );
    assert.deepEqual(
      additions.map((response) => response.status).sort((a, b) => a - b),
      [200, 200, 200, 201],
      JSON.stringify(additions),
    );
    assert.equal(additions.filter((response) => response.body.deduplicated).length, 3);
    const added = additions.find((response) => response.status === 201);
    assert.equal(added.body.member.userId, targetFixture.account.id);
    assert.equal(added.body.member.role, "MEMBER");
    assert.equal(added.body.member.canPost, true);
    assert.equal(added.body.member.passwordHash, undefined);
    assert.equal(added.body.member.roles, undefined);
    assert.equal(added.body.chat.participantCount, 4);
    assert.equal(added.body.chat.clientNonce, undefined);
    assert.equal(added.body.chat.clientRequestHash, undefined);
    assert.equal(
      await prisma.chatMember.count({
        where: {
          tenantId: tenant.id,
          chatId: groupId,
          userId: targetFixture.account.id,
        },
      }),
      1,
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          action: "chat.member.add",
          resourceId: `${groupId}:${targetFixture.account.id}`,
        },
      }),
      1,
    );
    assert.equal(
      await prisma.outboxEvent.count({ where: { tenantId: tenant.id } }),
      outboxBeforeAdd,
    );

    const ownerRemoval = await remove(user.id, adminToken);
    assert.equal(ownerRemoval.status, 409);
    assert.equal(ownerRemoval.body.code, "OWNER_REMOVE_FORBIDDEN");
    const forbiddenRemoval = await remove(targetFixture.account.id, memberToken);
    assert.equal(forbiddenRemoval.status, 403);
    assert.equal(forbiddenRemoval.body.code, "MEMBERSHIP_FORBIDDEN");
    const selfRemoval = await remove(user.id);
    assert.equal(selfRemoval.status, 409);
    assert.equal(selfRemoval.body.code, "OWNER_CANNOT_LEAVE");

    const sent = await request(`/chats/${groupId}/messages`, {
      method: "POST",
      token: targetToken,
      body: {
        clientMessageId: randomUUID(),
        text: `Managed participant message ${randomUUID()}`,
      },
    });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const outboxBeforeRemoval = await prisma.outboxEvent.count({
      where: { tenantId: tenant.id },
    });
    const removed = await remove(targetFixture.account.id, adminToken);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(removed.body.removed, true);
    assert.equal(removed.body.chat.participantCount, 3);
    assert.equal(
      removed.body.chat.participants.some(
        (participant) => participant.userId === targetFixture.account.id,
      ),
      false,
    );
    assert.equal(
      await prisma.chatMember.count({
        where: {
          tenantId: tenant.id,
          chatId: groupId,
          userId: targetFixture.account.id,
        },
      }),
      0,
    );
    assert.equal(
      await prisma.message.count({
        where: { tenantId: tenant.id, chatId: groupId, id: sent.body.id },
      }),
      1,
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: adminFixture.account.id,
          action: "chat.member.remove",
          resourceId: `${groupId}:${targetFixture.account.id}`,
        },
      }),
      1,
    );
    assert.equal(
      await prisma.outboxEvent.count({ where: { tenantId: tenant.id } }),
      outboxBeforeRemoval,
    );
    const removedChats = await request("/chats/page?limit=100", {
      token: targetToken,
    });
    assert.equal(removedChats.status, 200);
    assert.equal(
      removedChats.body.items.some((item) => item.id === groupId),
      false,
    );
    const removedPost = await request(`/chats/${groupId}/messages`, {
      method: "POST",
      token: targetToken,
      body: { clientMessageId: randomUUID(), text: "Removed participant post" },
    });
    assert.equal(removedPost.status, 403);
    const missingRemoval = await remove(targetFixture.account.id);
    assert.equal(missingRemoval.status, 404);
    assert.equal(missingRemoval.body.code, "MEMBER_NOT_FOUND");

    const channelResponse = await request("/chats", {
      method: "POST",
      token: session.tokens.accessToken,
      body: {
        clientNonce: `managed-channel-${randomUUID()}`,
        type: "CHANNEL",
        title: `Managed channel ${randomUUID()}`,
      },
    });
    assert.equal(channelResponse.status, 201, JSON.stringify(channelResponse.body));
    const channelId = channelResponse.body.chat.id;
    const channelAdd = await add(
      { userId: targetFixture.account.id },
      session.tokens.accessToken,
      channelId,
    );
    assert.equal(channelAdd.status, 201, JSON.stringify(channelAdd.body));
    assert.equal(channelAdd.body.member.canPost, false);
    const channelReplay = await add(
      { userId: targetFixture.account.id },
      session.tokens.accessToken,
      channelId,
    );
    assert.equal(channelReplay.status, 200);
    assert.equal(channelReplay.body.deduplicated, true);
    const channelPost = await request(`/chats/${channelId}/messages`, {
      method: "POST",
      token: targetToken,
      body: {
        clientMessageId: randomUUID(),
        text: `Managed channel forbidden post ${randomUUID()}`,
      },
    });
    assert.equal(channelPost.status, 403);
    assert.equal(channelPost.body.code, "POSTING_DISABLED");
    const channelRemoval = await remove(
      targetFixture.account.id,
      session.tokens.accessToken,
      channelId,
    );
    assert.equal(channelRemoval.status, 200, JSON.stringify(channelRemoval.body));
    assert.equal(channelRemoval.body.chat.participantCount, 1);
  });

  await t.test("group deletion is owner scoped, atomic and preserves audit", async () => {
    const memberPassword = `Delete-member-${randomUUID()}-password`;
    const member = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `delete-member-${randomUUID()}@example.test`,
        displayName: `Delete member ${randomUUID()}`,
        passwordHash: await argon2.hash(memberPassword),
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const memberLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: tenant.slug,
        email: member.email,
        password: memberPassword,
      },
    });
    assert.equal(memberLogin.status, 200);
    const memberToken = memberLogin.body.tokens.accessToken;

    const created = await request("/chats", {
      method: "POST",
      token: session.tokens.accessToken,
      body: {
        clientNonce: `delete-group-${randomUUID()}`,
        type: "GROUP",
        title: `Delete group ${randomUUID()}`,
        memberIds: [member.id],
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const groupId = created.body.chat.id;
    const sent = await request(`/chats/${groupId}/messages`, {
      method: "POST",
      token: session.tokens.accessToken,
      body: {
        clientMessageId: randomUUID(),
        text: `Delete group message ${randomUUID()}`,
      },
    });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const linkedInvitation = await request("/invitations", {
      method: "POST",
      token: session.tokens.accessToken,
      body: {
        email: `delete-linked-${randomUUID()}@example.test`,
        displayName: `Delete linked ${randomUUID()}`,
        chatId: groupId,
      },
    });
    assert.equal(linkedInvitation.status, 201, JSON.stringify(linkedInvitation.body));
    const workspaceInvitation = await request("/invitations", {
      method: "POST",
      token: session.tokens.accessToken,
      body: {
        email: `delete-workspace-${randomUUID()}@example.test`,
        displayName: `Delete workspace ${randomUUID()}`,
      },
    });
    assert.equal(workspaceInvitation.status, 201, JSON.stringify(workspaceInvitation.body));

    const malformed = await request("/chats/not-a-uuid", {
      method: "DELETE",
      token: session.tokens.accessToken,
    });
    assert.equal(malformed.status, 400);
    const memberDelete = await request(`/chats/${groupId}`, {
      method: "DELETE",
      token: memberToken,
    });
    assert.equal(memberDelete.status, 403);
    assert.equal(memberDelete.body.code, "CHAT_DELETE_FORBIDDEN");
    const otherLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: otherTenant.slug,
        email: otherUser.email,
        password,
      },
    });
    assert.equal(otherLogin.status, 200);
    const crossTenantDelete = await request(`/chats/${groupId}`, {
      method: "DELETE",
      token: otherLogin.body.tokens.accessToken,
    });
    assert.equal(crossTenantDelete.status, 403);
    assert.equal(await prisma.chat.count({ where: { id: groupId } }), 1);

    const outboxBefore = await prisma.outboxEvent.count({
      where: { tenantId: tenant.id },
    });
    const deleted = await request(`/chats/${groupId}`, {
      method: "DELETE",
      token: session.tokens.accessToken,
    });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.deepEqual(deleted.body, { chatId: groupId, deleted: true });
    assert.equal(await prisma.chat.count({ where: { id: groupId } }), 0);
    assert.equal(
      await prisma.chatMember.count({ where: { tenantId: tenant.id, chatId: groupId } }),
      0,
    );
    assert.equal(
      await prisma.message.count({ where: { tenantId: tenant.id, chatId: groupId } }),
      0,
    );
    assert.equal(
      await prisma.invitation.count({
        where: { tenantId: tenant.id, chatId: groupId },
      }),
      0,
    );
    assert.equal(
      await prisma.invitation.count({
        where: {
          tenantId: tenant.id,
          id: workspaceInvitation.body.invitation.id,
          status: "PENDING",
        },
      }),
      1,
    );
    assert.equal(
      await prisma.outboxEvent.count({ where: { tenantId: tenant.id } }),
      outboxBefore,
    );
    const deletionAudit = await prisma.auditLog.findMany({
      where: {
        tenantId: tenant.id,
        actorId: user.id,
        action: "chat.delete",
        resourceId: groupId,
      },
    });
    assert.equal(deletionAudit.length, 1);
    assert.equal(deletionAudit[0].metadata.type, "GROUP");
    assert.equal(deletionAudit[0].metadata.title, created.body.chat.title);
    assert.equal(typeof deletionAudit[0].metadata.correlationId, "string");

    const deletedRead = await request(`/chats/${groupId}/messages`, {
      token: memberToken,
    });
    assert.equal(deletedRead.status, 403);
    const memberChats = await request("/chats/page?limit=100", {
      token: memberToken,
    });
    assert.equal(memberChats.status, 200);
    assert.equal(memberChats.body.items.some((item) => item.id === groupId), false);
    const repeatedDelete = await request(`/chats/${groupId}`, {
      method: "DELETE",
      token: session.tokens.accessToken,
    });
    assert.equal(repeatedDelete.status, 403);
    assert.equal(
      await prisma.auditLog.count({
        where: { tenantId: tenant.id, action: "chat.delete", resourceId: groupId },
      }),
      1,
    );
  });

  await t.test("personal pinned chats preserve order, access and atomic replacement", async () => {
    const createAccessibleChat = async (label, additionalUserIds = []) => {
      const record = await prisma.chat.create({
        data: {
          tenantId: tenant.id,
          createdById: user.id,
          type: "GROUP",
          title: `${label} ${randomUUID()}`,
        },
      });
      await prisma.chatMember.createMany({
        data: [user.id, ...additionalUserIds].map((userId, index) => ({
          tenantId: tenant.id,
          chatId: record.id,
          userId,
          role: index === 0 ? "OWNER" : "MEMBER",
        })),
      });
      return record;
    };
    const memberPassword = `Pins-${randomUUID()}-password`;
    const member = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `pins-${randomUUID()}@example.test`,
        displayName: `Pinned chats ${randomUUID()}`,
        passwordHash: await argon2.hash(memberPassword),
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const second = await createAccessibleChat("Pinned second", [member.id]);
    const third = await createAccessibleChat("Pinned third", [member.id]);
    const deleted = await createAccessibleChat("Pinned deleted");
    const nonMember = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Pinned non-member ${randomUUID()}`,
      },
    });
    const memberLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: tenant.slug,
        email: member.email,
        password: memberPassword,
      },
    });
    assert.equal(memberLogin.status, 200);
    const otherLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: otherTenant.slug,
        email: otherUser.email,
        password,
      },
    });
    assert.equal(otherLogin.status, 200);

    const replace = (conversationIds, token = session.tokens.accessToken) =>
      request("/pinned-conversations", {
        method: "PUT",
        token,
        body: { conversationIds },
      });
    const list = (token = session.tokens.accessToken) =>
      request("/pinned-conversations", { token });
    const anonymousGet = await list(null);
    const anonymousPut = await replace([], null);
    assert.equal(anonymousGet.status, 401);
    assert.equal(anonymousPut.status, 401);
    for (const body of [
      {},
      { conversationIds: "not-an-array" },
      { conversationIds: ["not-a-uuid"] },
      { conversationIds: Array.from({ length: 9 }, () => randomUUID()) },
      { conversationIds: [], unexpected: true },
    ]) {
      const response = await request("/pinned-conversations", {
        method: "PUT",
        token: session.tokens.accessToken,
        body,
      });
      assert.equal(response.status, 400, JSON.stringify(response.body));
    }
    const duplicate = await replace([second.id, second.id]);
    assert.equal(duplicate.status, 400);
    assert.equal(duplicate.body.code, "DUPLICATE_PINNED_CONVERSATION");
    for (const conversationIds of [
      [randomUUID()],
      [otherChat.id],
      [nonMember.id],
    ]) {
      const response = await replace(conversationIds);
      assert.equal(response.status, 404, JSON.stringify(response.body));
      assert.equal(response.body.code, "CONVERSATION_NOT_FOUND");
    }

    const auditBefore = await prisma.auditLog.count({
      where: {
        tenantId: tenant.id,
        actorId: user.id,
        action: "user.pinned_conversations.update",
      },
    });
    assert.deepEqual((await list()).body, { pinnedConversationIds: [] });
    const ordered = [second.id, chat.id, third.id];
    const pinned = await replace(ordered);
    assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
    assert.deepEqual(pinned.body, { pinnedConversationIds: ordered });
    assert.deepEqual((await list()).body, pinned.body);
    assert.equal(pinned.body.tenantId, undefined);
    assert.equal(pinned.body.userId, undefined);
    assert.equal(pinned.body.position, undefined);
    assert.equal(pinned.body.passwordHash, undefined);
    const stored = await prisma.userConversationPin.findMany({
      where: { tenantId: tenant.id, userId: user.id },
      orderBy: { position: "asc" },
    });
    assert.deepEqual(
      stored.map((pin) => [pin.chatId, pin.position]),
      ordered.map((chatId, position) => [chatId, position]),
    );
    assert.deepEqual((await list(memberLogin.body.tokens.accessToken)).body, {
      pinnedConversationIds: [],
    });
    assert.deepEqual((await list(otherLogin.body.tokens.accessToken)).body, {
      pinnedConversationIds: [],
    });

    const reordered = [third.id, second.id];
    const reorderResponse = await replace(reordered);
    assert.equal(reorderResponse.status, 200);
    assert.deepEqual(reorderResponse.body, { pinnedConversationIds: reordered });
    const replacements = [
      [chat.id, third.id],
      [second.id, chat.id],
      [third.id],
      [second.id, third.id, chat.id],
      [],
      [chat.id, second.id],
    ];
    const concurrent = await Promise.all(
      replacements.map((conversationIds) => replace(conversationIds)),
    );
    for (let index = 0; index < concurrent.length; index += 1) {
      assert.equal(
        concurrent[index].status,
        200,
        JSON.stringify(concurrent[index].body),
      );
      assert.deepEqual(concurrent[index].body, {
        pinnedConversationIds: replacements[index],
      });
    }
    const afterRace = await list();
    assert.equal(afterRace.status, 200);
    assert.ok(
      replacements.some(
        (candidate) =>
          JSON.stringify(candidate) ===
          JSON.stringify(afterRace.body.pinnedConversationIds),
      ),
      JSON.stringify(afterRace.body),
    );
    const raceRows = await prisma.userConversationPin.findMany({
      where: { tenantId: tenant.id, userId: user.id },
      orderBy: { position: "asc" },
    });
    assert.deepEqual(
      raceRows.map((pin) => pin.chatId),
      afterRace.body.pinnedConversationIds,
    );
    assert.deepEqual(
      raceRows.map((pin) => pin.position),
      raceRows.map((_, index) => index),
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: user.id,
          action: "user.pinned_conversations.update",
        },
      }),
      auditBefore + 2 + replacements.length,
    );

    const memberPins = [second.id, third.id];
    const memberPinned = await replace(
      memberPins,
      memberLogin.body.tokens.accessToken,
    );
    assert.equal(memberPinned.status, 200);
    await prisma.chatMember.delete({
      where: {
        tenantId_chatId_userId: {
          tenantId: tenant.id,
          chatId: second.id,
          userId: member.id,
        },
      },
    });
    assert.deepEqual((await list(memberLogin.body.tokens.accessToken)).body, {
      pinnedConversationIds: [third.id],
    });
    assert.equal(
      await prisma.userConversationPin.count({
        where: { tenantId: tenant.id, userId: member.id },
      }),
      2,
    );

    assert.equal((await replace([deleted.id])).status, 200);
    const deletedChat = await request(`/chats/${deleted.id}`, {
      method: "DELETE",
      token: session.tokens.accessToken,
    });
    assert.equal(deletedChat.status, 200, JSON.stringify(deletedChat.body));
    assert.deepEqual((await list()).body, { pinnedConversationIds: [] });
    assert.equal(
      await prisma.userConversationPin.count({
        where: { tenantId: tenant.id, userId: user.id, chatId: deleted.id },
      }),
      0,
    );
    assert.deepEqual((await list(memberLogin.body.tokens.accessToken)).body, {
      pinnedConversationIds: [third.id],
    });

    assert.deepEqual((await replace([])).body, { pinnedConversationIds: [] });
    assert.deepEqual(
      (await replace([], memberLogin.body.tokens.accessToken)).body,
      { pinnedConversationIds: [] },
    );
    assert.equal(
      await prisma.userConversationPin.count({
        where: { tenantId: tenant.id, userId: { in: [user.id, member.id] } },
      }),
      0,
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: user.id,
          action: "user.pinned_conversations.update",
        },
      }),
      auditBefore + replacements.length + 4,
    );
  });

  await t.test("global notification preferences preserve defaults, partial updates and tenant isolation", async () => {
    const path = "/notifications/preferences";
    const get = (token = session.tokens.accessToken) => request(path, { token });
    const patch = (body, token = session.tokens.accessToken) =>
      request(path, { method: "PATCH", token, body });
    const defaults = {
      pushEnabled: true,
      messageNotifications: true,
      callNotifications: true,
      showPreviews: false,
      soundEnabled: true,
      updatedAt: null,
    };
    assert.equal((await get(null)).status, 401);
    assert.equal((await patch({ pushEnabled: false }, null)).status, 401);

    await prisma.globalNotificationPreference.create({
      data: {
        tenantId: otherTenant.id,
        userId: otherUser.id,
        pushEnabled: false,
        messageNotifications: false,
        callNotifications: false,
        showPreviews: true,
        soundEnabled: false,
      },
    });
    assert.deepEqual((await get()).body, { preferences: defaults });

    const invalidBodies = [
      {},
      { pushEnabled: null },
      { messageNotifications: "yes" },
      { callNotifications: 0 },
      { showPreviews: [] },
      { soundEnabled: {} },
      { unexpected: true },
    ];
    for (const body of invalidBodies) {
      const response = await patch(body);
      assert.equal(response.status, 400, `${JSON.stringify(body)} -> ${JSON.stringify(response.body)}`);
    }
    assert.equal((await patch({})).body.code, "NOTIFICATION_PREFERENCES_PATCH_EMPTY");
    assert.equal(
      await prisma.globalNotificationPreference.count({
        where: { tenantId: tenant.id, userId: user.id },
      }),
      0,
    );

    const auditBefore = await prisma.auditLog.count({
      where: {
        tenantId: tenant.id,
        actorId: user.id,
        action: "notification.preferences.updated",
        resourceId: user.id,
      },
    });
    const first = await patch({ pushEnabled: false, showPreviews: true });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.preferences, {
      pushEnabled: false,
      messageNotifications: true,
      callNotifications: true,
      showPreviews: true,
      soundEnabled: true,
      updatedAt: first.body.preferences.updatedAt,
    });
    assert.ok(first.body.preferences.updatedAt);
    assert.equal(first.body.preferences.tenantId, undefined);
    assert.equal(first.body.preferences.userId, undefined);
    assert.deepEqual((await get()).body, first.body);

    const second = await patch({ messageNotifications: false });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.preferences.pushEnabled, false);
    assert.equal(second.body.preferences.messageNotifications, false);
    assert.equal(second.body.preferences.showPreviews, true);
    assert.equal((await patch({ soundEnabled: true })).status, 200);

    const parallel = await Promise.all([
      patch({ callNotifications: false }),
      patch({ soundEnabled: false }),
    ]);
    for (const response of parallel) {
      assert.equal(response.status, 200, JSON.stringify(response.body));
    }
    const merged = await get();
    assert.equal(merged.body.preferences.pushEnabled, false);
    assert.equal(merged.body.preferences.messageNotifications, false);
    assert.equal(merged.body.preferences.callNotifications, false);
    assert.equal(merged.body.preferences.showPreviews, true);
    assert.equal(merged.body.preferences.soundEnabled, false);
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: user.id,
          action: "notification.preferences.updated",
          resourceId: user.id,
        },
      }),
      auditBefore + 5,
    );
    const changedFieldsAudit = await prisma.auditLog.findFirstOrThrow({
      where: {
        tenantId: tenant.id,
        actorId: user.id,
        action: "notification.preferences.updated",
        resourceId: user.id,
        metadata: { path: ["changedFields"], equals: ["pushEnabled", "showPreviews"] },
      },
    });
    assert.equal(changedFieldsAudit.resourceType, "user");
    const isolated = await prisma.globalNotificationPreference.findUniqueOrThrow({
      where: {
        tenantId_userId: { tenantId: otherTenant.id, userId: otherUser.id },
      },
    });
    assert.equal(isolated.pushEnabled, false);
    assert.equal(isolated.showPreviews, true);
    assert.equal(isolated.soundEnabled, false);
    assert.equal(
      await prisma.globalNotificationPreference.count({
        where: { tenantId: { in: [tenant.id, otherTenant.id] } },
      }),
      2,
    );
    assert.equal((await request("/auth/me", { token: session.tokens.accessToken })).status, 200);
  });

  await t.test("contacts preserve native directory fields, tenant access and atomic audit", async () => {
    const contactMarker = randomUUID().slice(0, 8);
    const passwordHash = await argon2.hash(`Contacts-${randomUUID()}-password`);
    const createAccount = (label, status = "ACTIVE") =>
      prisma.user.create({
        data: {
          tenantId: tenant.id,
          email: `${label}-${randomUUID()}@example.test`,
          displayName: `${label} ${contactMarker}`,
          passwordHash,
          roles: ["EMPLOYEE"],
          status,
        },
      });
    const alpha = await createAccount("contact-alpha");
    const beta = await createAccount("contact-beta");
    const suspended = await createAccount("contact-suspended", "SUSPENDED");
    const list = (suffix = "", token = session.tokens.accessToken) =>
      request(`/contacts${suffix}`, { token });
    const add = (userId, token = session.tokens.accessToken) =>
      request("/contacts", { method: "POST", token, body: { userId } });
    const remove = (userId, token = session.tokens.accessToken) =>
      request(`/contacts?userId=${encodeURIComponent(userId)}`, { method: "DELETE", token });

    assert.equal((await list("", null)).status, 401);
    assert.equal((await add(alpha.id, null)).status, 401);
    assert.equal((await remove(alpha.id, null)).status, 401);
    assert.deepEqual((await list()).body, { contacts: [] });
    for (const limit of ["0", "101", "1.5", "abc"]) {
      assert.equal((await list(`?limit=${limit}`)).status, 400);
    }
    assert.equal((await list(`?q=${"x".repeat(101)}`)).status, 400);
    assert.equal(
      (await request("/contacts", {
        method: "POST",
        token: session.tokens.accessToken,
        body: {},
      })).status,
      400,
    );
    assert.equal((await add("not-a-uuid")).status, 400);
    assert.equal((await add(user.id)).status, 409);
    assert.equal((await add(user.id)).body.code, "CONTACT_SELF");
    for (const userId of [randomUUID(), otherUser.id, suspended.id]) {
      const response = await add(userId);
      assert.equal(response.status, 404, JSON.stringify(response.body));
      assert.equal(response.body.code, "USER_NOT_FOUND");
    }

    const first = await add(alpha.id);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.deepEqual(first.body.contact, {
      id: alpha.id,
      email: alpha.email,
      displayName: alpha.displayName,
      avatarUrl: null,
      roles: ["EMPLOYEE"],
      status: "ACTIVE",
      lastSeenAt: null,
      isContact: true,
    });
    assert.equal(first.body.contact.accountType, undefined);
    assert.equal(first.body.contact.jobTitle, undefined);
    assert.equal(first.body.contact.passwordHash, undefined);
    assert.equal(first.body.contact.tokenVersion, undefined);
    assert.equal((await add(alpha.id)).status, 201);
    assert.equal(
      await prisma.contact.count({
        where: { tenantId: tenant.id, ownerUserId: user.id, contactUserId: alpha.id },
      }),
      1,
    );

    const parallel = await Promise.all([add(beta.id), add(beta.id)]);
    for (const response of parallel) {
      assert.equal(response.status, 201, JSON.stringify(response.body));
    }
    assert.equal(
      await prisma.contact.count({
        where: { tenantId: tenant.id, ownerUserId: user.id, contactUserId: beta.id },
      }),
      1,
    );
    const both = await list(`?q=${contactMarker}`);
    assert.equal(both.status, 200, JSON.stringify(both.body));
    assert.deepEqual(
      both.body.contacts.map((contact) => contact.id),
      [alpha.id, beta.id],
    );
    assert.equal((await list(`?q=${contactMarker}&limit=1`)).body.contacts.length, 1);
    assert.deepEqual(
      (await list(`?q=${encodeURIComponent(alpha.displayName.toUpperCase())}`)).body.contacts.map((contact) => contact.id),
      [alpha.id],
    );
    assert.deepEqual(
      (await list(`?q=${encodeURIComponent(beta.email)}`)).body.contacts.map((contact) => contact.id),
      [beta.id],
    );
    assert.deepEqual((await list("?q=no-such-contact")).body, { contacts: [] });
    assert.equal(
      await prisma.auditLog.count({
        where: { tenantId: tenant.id, actorId: user.id, action: "contact.add" },
      }),
      4,
    );

    assert.equal((await remove("not-a-uuid")).status, 400);
    assert.equal(
      (await request("/contacts", { method: "DELETE", token: session.tokens.accessToken })).status,
      400,
    );
    assert.deepEqual((await remove(randomUUID())).body, { removed: true });
    assert.deepEqual((await remove(alpha.id)).body, { removed: true });
    assert.deepEqual((await remove(alpha.id)).body, { removed: true });
    assert.deepEqual(
      (await list(`?q=${contactMarker}`)).body.contacts.map((contact) => contact.id),
      [beta.id],
    );
    assert.equal(
      await prisma.auditLog.count({
        where: { tenantId: tenant.id, actorId: user.id, action: "contact.remove" },
      }),
      3,
    );

    await prisma.user.update({
      where: { id: beta.id },
      data: { status: "SUSPENDED" },
    });
    assert.deepEqual((await list(`?q=${contactMarker}`)).body, { contacts: [] });
    assert.equal((await add(beta.id)).status, 404);
    assert.equal(
      await prisma.contact.count({
        where: { tenantId: tenant.id, ownerUserId: user.id },
      }),
      1,
    );
    assert.equal((await request("/auth/me", { token: session.tokens.accessToken })).status, 200);
  });

  await t.test("directory search preserves Unicode exact-first ordering and tenant isolation", async () => {
    const searchMarker = `Поиск-${randomUUID().slice(0, 8)}`;
    const wildcardToken = `%_${randomUUID().slice(0, 8)}`;
    const passwordHash = await argon2.hash(`Directory-${randomUUID()}-password`);
    const createAccount = (label, displayName, tenantId = tenant.id, status = "ACTIVE") =>
      prisma.user.create({
        data: {
          tenantId,
          email: `${label}-${randomUUID()}@example.test`,
          displayName,
          passwordHash,
          roles: ["EMPLOYEE"],
          status,
        },
      });
    const exact = await createAccount("directory-exact", searchMarker);
    const partial = await createAccount("directory-partial", `ААА ${searchMarker}`);
    const wildcard = await createAccount("directory-wildcard", `Literal ${wildcardToken}`);
    const suspended = await createAccount(
      "directory-suspended",
      `Suspended ${searchMarker}`,
      tenant.id,
      "SUSPENDED",
    );
    const foreign = await createAccount(
      "directory-foreign",
      `Foreign ${searchMarker}`,
      otherTenant.id,
    );
    const search = (suffix = "", token = session.tokens.accessToken) =>
      request(`/users/search${suffix}`, { token });

    assert.equal((await search("", null)).status, 401);
    for (const limit of ["0", "51", "1.5", "abc"]) {
      assert.equal((await search(`?limit=${limit}`)).status, 400);
    }
    assert.equal((await search(`?q=${"x".repeat(101)}`)).status, 400);

    const literalWildcard = await search(`?q=${encodeURIComponent(wildcardToken)}`);
    assert.equal(literalWildcard.status, 200, JSON.stringify(literalWildcard.body));
    assert.deepEqual(
      literalWildcard.body.users.map((directoryUser) => directoryUser.id),
      [wildcard.id],
    );

    const result = await search(`?q=${encodeURIComponent(searchMarker.toUpperCase())}`);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.cursor, null);
    assert.deepEqual(
      result.body.users.map((directoryUser) => directoryUser.id),
      [exact.id, partial.id],
    );
    assert.deepEqual(result.body.users[0], {
      id: exact.id,
      email: exact.email,
      displayName: exact.displayName,
      avatarUrl: null,
      roles: ["EMPLOYEE"],
      status: "ACTIVE",
      lastSeenAt: null,
    });
    for (const field of ["passwordHash", "tokenVersion", "accountType", "jobTitle", "isContact"]) {
      assert.equal(result.body.users[0][field], undefined);
    }
    for (const excluded of [user.id, otherUser.id, suspended.id, foreign.id]) {
      assert.equal(result.body.users.some((directoryUser) => directoryUser.id === excluded), false);
    }

    const limited = await search(`?q=${searchMarker}&limit=1`);
    assert.equal(limited.status, 200, JSON.stringify(limited.body));
    assert.deepEqual(limited.body, {
      users: [result.body.users[0]],
      cursor: null,
    });
    assert.equal((await search(`?q=${searchMarker}&limit=2`)).body.users.length, 2);
    assert.deepEqual(
      (await search(`?q=${encodeURIComponent(partial.email.toUpperCase())}`)).body.users.map(
        (directoryUser) => directoryUser.id,
      ),
      [partial.id],
    );
    assert.deepEqual((await search("?q=no-such-directory-user")).body, {
      users: [],
      cursor: null,
    });

    const allUsers = await search("?limit=50");
    assert.equal(allUsers.status, 200, JSON.stringify(allUsers.body));
    for (const excluded of [user.id, otherUser.id, suspended.id, foreign.id]) {
      assert.equal(allUsers.body.users.some((directoryUser) => directoryUser.id === excluded), false);
    }
    assert.equal((await request("/auth/me", { token: session.tokens.accessToken })).status, 200);
  });

  await t.test("conversation notification preferences validate, normalize and reset atomically", async () => {
    const path = `/conversations/${chat.id}/notification-preferences`;
    const get = (token = session.tokens.accessToken, target = path) =>
      request(target, { token });
    const patch = (body, token = session.tokens.accessToken, target = path) =>
      request(target, { method: "PATCH", token, body });
    const reset = (token = session.tokens.accessToken, target = path) =>
      request(target, { method: "DELETE", token });
    const defaults = {
      conversationId: chat.id,
      mode: "all",
      callNotifications: true,
      mutedUntil: null,
      updatedAt: null,
    };
    assert.equal((await get(null)).status, 401);
    assert.equal((await patch({ mode: "all" }, null)).status, 401);
    assert.equal((await reset(null)).status, 401);
    assert.equal(
      (await get(session.tokens.accessToken, "/conversations/not-a-uuid/notification-preferences")).status,
      400,
    );
    const nonMember = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Notification non-member ${randomUUID()}`,
      },
    });
    for (const conversationId of [randomUUID(), otherChat.id, nonMember.id]) {
      const response = await get(
        session.tokens.accessToken,
        `/conversations/${conversationId}/notification-preferences`,
      );
      assert.equal(response.status, 404, JSON.stringify(response.body));
      assert.equal(response.body.code, "CONVERSATION_NOT_FOUND");
    }
    assert.deepEqual((await get()).body, { preferences: defaults });

    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const invalidBodies = [
      {},
      { mode: "invalid" },
      { mode: null },
      { callNotifications: "yes" },
      { callNotifications: null },
      { mutedUntil: 123 },
      { mode: "muted", mutedUntil: "not-a-date" },
      { mode: "muted", mutedUntil: new Date(Date.now() - 1000).toISOString() },
      { mode: "muted", mutedUntil: new Date(Date.now() + 30_000).toISOString() },
      {
        mode: "muted",
        mutedUntil: new Date(Date.now() + 366 * 24 * 60 * 60 * 1000).toISOString(),
      },
      { mode: "all", mutedUntil: future },
      { unexpected: true },
    ];
    for (const body of invalidBodies) {
      const response = await patch(body);
      assert.equal(response.status, 400, `${JSON.stringify(body)} -> ${JSON.stringify(response.body)}`);
    }
    assert.equal((await patch({})).body.code, "CONVERSATION_NOTIFICATION_PATCH_EMPTY");
    assert.equal(
      (await patch({ mode: "all", mutedUntil: future })).body.code,
      "MUTED_UNTIL_REQUIRES_MUTED_MODE",
    );

    const auditBefore = await prisma.auditLog.count({
      where: {
        tenantId: tenant.id,
        actorId: user.id,
        action: "notification.conversation_preferences.updated",
        resourceId: `${chat.id}:${user.id}`,
      },
    });
    const mentions = await patch({ mode: "mentions", callNotifications: false });
    assert.equal(mentions.status, 200, JSON.stringify(mentions.body));
    assert.equal(mentions.body.preferences.conversationId, chat.id);
    assert.equal(mentions.body.preferences.mode, "mentions");
    assert.equal(mentions.body.preferences.callNotifications, false);
    assert.equal(mentions.body.preferences.mutedUntil, null);
    assert.ok(mentions.body.preferences.updatedAt);
    assert.equal(mentions.body.preferences.tenantId, undefined);
    assert.equal(mentions.body.preferences.userId, undefined);
    assert.equal(mentions.body.preferences.passwordHash, undefined);

    const muted = await patch({ mode: "muted", mutedUntil: future });
    assert.equal(muted.status, 200, JSON.stringify(muted.body));
    assert.equal(muted.body.preferences.mode, "muted");
    assert.equal(muted.body.preferences.callNotifications, false);
    assert.equal(muted.body.preferences.mutedUntil, future);
    assert.deepEqual((await get()).body, muted.body);
    const indefinite = await patch({ mutedUntil: null });
    assert.equal(indefinite.status, 200);
    assert.equal(indefinite.body.preferences.mode, "muted");
    assert.equal(indefinite.body.preferences.mutedUntil, null);
    const unmuted = await patch({ mode: "all" });
    assert.equal(unmuted.status, 200);
    assert.equal(unmuted.body.preferences.mutedUntil, null);
    assert.equal(unmuted.body.preferences.callNotifications, false);

    assert.equal((await patch({ mode: "muted", mutedUntil: future })).status, 200);
    const expiredTimestamp = new Date("2026-01-01T00:00:00.000Z");
    await prisma.conversationNotificationPreference.update({
      where: { chatId_userId: { chatId: chat.id, userId: user.id } },
      data: { mutedUntil: expiredTimestamp },
    });
    const expired = await get();
    assert.equal(expired.status, 200);
    assert.equal(expired.body.preferences.mode, "all");
    assert.equal(expired.body.preferences.mutedUntil, null);
    assert.equal(expired.body.preferences.callNotifications, false);
    const afterExpiry = await patch({ callNotifications: true });
    assert.equal(afterExpiry.status, 200);
    assert.equal(afterExpiry.body.preferences.mode, "all");
    assert.equal(afterExpiry.body.preferences.callNotifications, true);

    const parallel = await Promise.all([
      patch({ mode: "mentions" }),
      patch({ callNotifications: false }),
    ]);
    for (const response of parallel) {
      assert.equal(response.status, 200, JSON.stringify(response.body));
    }
    const merged = await get();
    assert.equal(merged.body.preferences.mode, "mentions");
    assert.equal(merged.body.preferences.callNotifications, false);
    assert.equal(merged.body.preferences.mutedUntil, null);
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: user.id,
          action: "notification.conversation_preferences.updated",
          resourceId: `${chat.id}:${user.id}`,
        },
      }),
      auditBefore + 8,
    );
    const changedFieldsAudit = await prisma.auditLog.findFirstOrThrow({
      where: {
        tenantId: tenant.id,
        actorId: user.id,
        action: "notification.conversation_preferences.updated",
        resourceId: `${chat.id}:${user.id}`,
        metadata: { path: ["changedFields"], equals: ["mode", "callNotifications"] },
      },
    });
    assert.equal(changedFieldsAudit.resourceType, "conversation_notification_preferences");

    const resetResponse = await reset();
    assert.equal(resetResponse.status, 200, JSON.stringify(resetResponse.body));
    assert.deepEqual(resetResponse.body, { preferences: defaults });
    assert.deepEqual((await get()).body, { preferences: defaults });
    assert.equal(
      await prisma.conversationNotificationPreference.count({
        where: { tenantId: tenant.id, chatId: chat.id, userId: user.id },
      }),
      0,
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: user.id,
          action: "notification.conversation_preferences.reset",
          resourceId: `${chat.id}:${user.id}`,
        },
      }),
      1,
    );

    const disposable = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Notification cascade ${randomUUID()}`,
        members: {
          create: { userId: user.id, role: "OWNER" },
        },
      },
    });
    const disposablePath = `/conversations/${disposable.id}/notification-preferences`;
    assert.equal(
      (await patch({ mode: "muted" }, session.tokens.accessToken, disposablePath)).status,
      200,
    );
    assert.equal(
      (await request(`/chats/${disposable.id}`, {
        method: "DELETE",
        token: session.tokens.accessToken,
      })).status,
      200,
    );
    assert.equal(
      await prisma.conversationNotificationPreference.count({
        where: { tenantId: tenant.id, chatId: disposable.id },
      }),
      0,
    );
  });

  await t.test("conversation pinned topics preserve access, safety and atomic audit", async () => {
    const memberPassword = `Topics-${randomUUID()}-password`;
    const member = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `topics-${randomUUID()}@example.test`,
        displayName: `Pinned topic member ${randomUUID()}`,
        passwordHash: await argon2.hash(memberPassword),
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const topicChat = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Pinned topic group ${randomUUID()}`,
        members: {
          create: [
            { userId: user.id, role: "OWNER" },
            { userId: member.id, role: "MEMBER", canPost: true },
          ],
        },
      },
    });
    const channel = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "CHANNEL",
        title: `Pinned topic channel ${randomUUID()}`,
        members: {
          create: [
            { userId: user.id, role: "OWNER" },
            { userId: member.id, role: "MEMBER", canPost: false },
          ],
        },
      },
    });
    const nonMemberChat = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Pinned topic non-member ${randomUUID()}`,
      },
    });
    const createMessage = (chatId, text, extra = {}) =>
      prisma.message.create({
        data: {
          tenantId: tenant.id,
          chatId,
          senderId: user.id,
          text,
          ...extra,
        },
      });
    const secret = `pin-secret-${randomUUID()}`;
    const first = await createMessage(topicChat.id, `Pinned topic ${randomUUID()}`, {
      metadata: { secret },
    });
    const longBody = `😀`.repeat(239) + `🚀private-${randomUUID()}`;
    const unicode = await createMessage(topicChat.id, longBody);
    const alternate = await createMessage(
      topicChat.id,
      `Alternate pinned topic ${randomUUID()}`,
    );
    const racing = await createMessage(
      topicChat.id,
      `Concurrent pinned topic ${randomUUID()}`,
    );
    const channelMessage = await createMessage(
      channel.id,
      `Channel pinned topic ${randomUUID()}`,
    );
    const deletedMessage = await createMessage(
      topicChat.id,
      "Deleted pinned topic",
      { deletedAt: new Date() },
    );
    const memberLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: tenant.slug,
        email: member.email,
        password: memberPassword,
      },
    });
    assert.equal(memberLogin.status, 200, JSON.stringify(memberLogin.body));
    const otherLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: otherTenant.slug,
        email: otherUser.email,
        password,
      },
    });
    assert.equal(otherLogin.status, 200, JSON.stringify(otherLogin.body));
    const memberToken = memberLogin.body.tokens.accessToken;
    const otherToken = otherLogin.body.tokens.accessToken;
    const path = (chatId = topicChat.id) => `/conversations/${chatId}/pin`;
    const get = (token = session.tokens.accessToken, chatId = topicChat.id) =>
      request(path(chatId), { token });
    const put = (
      messageId,
      token = session.tokens.accessToken,
      chatId = topicChat.id,
    ) => request(path(chatId), { method: "PUT", token, body: { messageId } });
    const unpin = (token = session.tokens.accessToken, chatId = topicChat.id) =>
      request(path(chatId), { method: "DELETE", token });

    assert.equal((await get(null)).status, 401);
    assert.equal((await put(first.id, null)).status, 401);
    assert.equal((await unpin(null)).status, 401);
    assert.equal((await get(session.tokens.accessToken, "not-a-uuid")).status, 400);
    assert.equal((await put("not-a-uuid")).status, 400);
    const unexpectedField = await request(path(), {
      method: "PUT",
      token: session.tokens.accessToken,
      body: { messageId: first.id, unexpected: true },
    });
    assert.equal(unexpectedField.status, 400);
    assert.deepEqual((await get()).body, { conversationId: topicChat.id, pin: null });

    for (const messageId of [
      randomUUID(),
      channelMessage.id,
      otherMessage.id,
      deletedMessage.id,
    ]) {
      const response = await put(messageId);
      assert.equal(response.status, 404, JSON.stringify(response.body));
      assert.equal(response.body.code, "PIN_MESSAGE_NOT_FOUND");
    }
    assert.equal((await get(otherToken)).status, 403);
    assert.equal((await get(memberToken, nonMemberChat.id)).status, 403);
    assert.equal((await put(first.id, otherToken)).status, 403);
    assert.equal((await unpin(otherToken)).status, 403);
    assert.equal(await prisma.conversationPin.count(), 0);

    const pinned = await put(first.id);
    assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
    assert.equal(pinned.body.conversationId, topicChat.id);
    assert.deepEqual(Object.keys(pinned.body).sort(), ["conversationId", "pin"]);
    assert.deepEqual(Object.keys(pinned.body.pin).sort(), [
      "body",
      "createdAt",
      "id",
      "kind",
      "pinnedAt",
      "sender",
    ]);
    assert.equal(pinned.body.pin.id, first.id);
    assert.equal(pinned.body.pin.body, first.text);
    assert.equal(pinned.body.pin.sender.displayName, user.displayName);
    assert.deepEqual(Object.keys(pinned.body.pin.sender), ["displayName"]);
    assert.equal(pinned.body.pin.kind, "TEXT");
    assert.equal(pinned.body.pin.createdAt, first.createdAt.toISOString());
    assert.ok(pinned.body.pin.pinnedAt);
    assert.equal(JSON.stringify(pinned.body).includes(secret), false);
    assert.deepEqual((await get()).body, pinned.body);

    const unicodePin = await put(unicode.id);
    assert.equal(unicodePin.status, 200, JSON.stringify(unicodePin.body));
    assert.equal(unicodePin.body.pin.body, `😀`.repeat(239) + "…");
    assert.equal(Array.from(unicodePin.body.pin.body).length, 240);
    assert.equal(unicodePin.body.pin.body.includes("🚀"), false);
    assert.equal(unicodePin.body.pin.body.includes("private-"), false);

    const memberPinned = await put(first.id, memberToken);
    assert.equal(memberPinned.status, 200, JSON.stringify(memberPinned.body));
    assert.equal(memberPinned.body.pin.id, first.id);
    await prisma.chatMember.update({
      where: {
        tenantId_chatId_userId: {
          tenantId: tenant.id,
          chatId: topicChat.id,
          userId: member.id,
        },
      },
      data: { canPost: false },
    });
    const readOnlyGroupPut = await put(unicode.id, memberToken);
    assert.equal(readOnlyGroupPut.status, 403);
    assert.equal(readOnlyGroupPut.body.code, "PIN_FORBIDDEN");
    assert.equal((await unpin(memberToken)).status, 403);
    await prisma.chatMember.update({
      where: {
        tenantId_chatId_userId: {
          tenantId: tenant.id,
          chatId: topicChat.id,
          userId: member.id,
        },
      },
      data: { canPost: true },
    });

    assert.deepEqual((await get(memberToken, channel.id)).body, {
      conversationId: channel.id,
      pin: null,
    });
    const channelForbidden = await put(channelMessage.id, memberToken, channel.id);
    assert.equal(channelForbidden.status, 403);
    assert.equal(channelForbidden.body.code, "PIN_FORBIDDEN");
    assert.equal((await put(channelMessage.id, session.tokens.accessToken, channel.id)).status, 200);
    const channelDeleteForbidden = await unpin(memberToken, channel.id);
    assert.equal(channelDeleteForbidden.status, 403);
    assert.equal(channelDeleteForbidden.body.code, "PIN_FORBIDDEN");
    assert.equal((await get(memberToken, channel.id)).body.pin.id, channelMessage.id);

    assert.equal((await put(unicode.id)).status, 200);
    await prisma.message.update({
      where: { id: unicode.id },
      data: { deletedAt: new Date() },
    });
    const [staleRead, concurrentReplacement] = await Promise.all([
      get(),
      put(first.id),
    ]);
    assert.equal(staleRead.status, 200);
    assert.equal(concurrentReplacement.status, 200);
    assert.equal(concurrentReplacement.body.pin.id, first.id);
    assert.equal((await get()).body.pin.id, first.id);
    assert.equal(
      await prisma.conversationPin.count({
        where: { tenantId: tenant.id, chatId: topicChat.id },
      }),
      1,
    );

    await prisma.message.update({
      where: { id: first.id },
      data: { deletedAt: new Date() },
    });
    assert.deepEqual((await get()).body, { conversationId: topicChat.id, pin: null });
    assert.equal(
      await prisma.conversationPin.count({
        where: { tenantId: tenant.id, chatId: topicChat.id },
      }),
      0,
    );

    await prisma.conversationPin.create({
      data: {
        tenantId: tenant.id,
        chatId: topicChat.id,
        messageId: channelMessage.id,
        pinnedById: user.id,
      },
    });
    assert.deepEqual((await get()).body, { conversationId: topicChat.id, pin: null });
    assert.equal(
      await prisma.conversationPin.count({
        where: { tenantId: tenant.id, chatId: topicChat.id },
      }),
      0,
    );

    const concurrentPins = await Promise.all([put(alternate.id), put(racing.id)]);
    for (const response of concurrentPins) {
      assert.equal(response.status, 200, JSON.stringify(response.body));
    }
    const raceRows = await prisma.conversationPin.findMany({
      where: { tenantId: tenant.id, chatId: topicChat.id },
    });
    assert.equal(raceRows.length, 1);
    assert.ok([alternate.id, racing.id].includes(raceRows[0].messageId));
    assert.equal((await get()).body.pin.id, raceRows[0].messageId);

    const unpinAuditBefore = await prisma.auditLog.count({
      where: {
        tenantId: tenant.id,
        action: "conversation.unpin",
        resourceType: "conversation_pin",
        resourceId: topicChat.id,
      },
    });
    const concurrentDeletes = await Promise.all([unpin(), unpin()]);
    for (const response of concurrentDeletes) {
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.deepEqual(response.body, { conversationId: topicChat.id, pin: null });
    }
    assert.deepEqual((await unpin()).body, { conversationId: topicChat.id, pin: null });
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          action: "conversation.unpin",
          resourceType: "conversation_pin",
          resourceId: topicChat.id,
        },
      }),
      unpinAuditBefore + 1,
    );

    const disposable = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Pinned topic cascade ${randomUUID()}`,
        members: { create: { userId: user.id, role: "OWNER" } },
      },
    });
    const disposableMessage = await createMessage(
      disposable.id,
      `Cascade pinned topic ${randomUUID()}`,
    );
    assert.equal((await put(disposableMessage.id, session.tokens.accessToken, disposable.id)).status, 200);
    const deletedChat = await request(`/chats/${disposable.id}`, {
      method: "DELETE",
      token: session.tokens.accessToken,
    });
    assert.equal(deletedChat.status, 200, JSON.stringify(deletedChat.body));
    assert.equal(
      await prisma.conversationPin.count({
        where: { tenantId: tenant.id, chatId: disposable.id },
      }),
      0,
    );
  });

  await t.test("message reactions preserve toggles, idempotency, aggregates and tenant access", async () => {
    const memberPassword = `Reactions-${randomUUID()}-password`;
    const member = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `reactions-${randomUUID()}@example.test`,
        displayName: `Reaction member ${randomUUID()}`,
        passwordHash: await argon2.hash(memberPassword),
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const reactionChat = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Reaction group ${randomUUID()}`,
        members: {
          create: [
            { userId: user.id, role: "OWNER" },
            { userId: member.id, role: "MEMBER", canPost: true },
          ],
        },
      },
    });
    const channel = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "CHANNEL",
        title: `Reaction channel ${randomUUID()}`,
        members: {
          create: [
            { userId: user.id, role: "OWNER" },
            { userId: member.id, role: "MEMBER", canPost: false },
          ],
        },
      },
    });
    const otherChat = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Reaction other chat ${randomUUID()}`,
        members: { create: { userId: user.id, role: "OWNER" } },
      },
    });
    const nonMemberChat = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Reaction non-member ${randomUUID()}`,
      },
    });
    const createMessage = (chatId, text, extra = {}) =>
      prisma.message.create({
        data: {
          tenantId: tenant.id,
          chatId,
          senderId: user.id,
          text,
          ...extra,
        },
      });
    const channelMessage = await createMessage(
      channel.id,
      `Reaction channel message ${randomUUID()}`,
    );
    const crossChatMessage = await createMessage(
      otherChat.id,
      `Reaction cross-chat message ${randomUUID()}`,
    );
    const nonMemberMessage = await createMessage(
      nonMemberChat.id,
      `Reaction non-member message ${randomUUID()}`,
    );
    const deletedMessage = await createMessage(
      reactionChat.id,
      `Reaction deleted message ${randomUUID()}`,
      { deletedAt: new Date() },
    );
    const login = async (emailAddress, accountPassword, organizationSlug) => {
      const response = await request("/auth/login", {
        method: "POST",
        ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
        body: {
          organizationSlug,
          email: emailAddress,
          password: accountPassword,
        },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body.tokens.accessToken;
    };
    const memberToken = await login(member.email, memberPassword, tenant.slug);
    const otherToken = await login(otherUser.email, password, otherTenant.slug);
    const ownerToken = session.tokens.accessToken;
    const messageBody = {
      clientMessageId: randomUUID(),
      text: `Reaction target ${randomUUID()}`,
    };
    const sent = await request(`/chats/${reactionChat.id}/messages`, {
      method: "POST",
      token: ownerToken,
      body: messageBody,
    });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    assert.deepEqual(sent.body.reactions, []);
    const messageId = sent.body.id;
    const path = (chatId = reactionChat.id, targetId = messageId) =>
      `/conversations/${chatId}/messages/${targetId}/reactions`;
    const toggle = (body, token = ownerToken, chatId, targetId) =>
      request(path(chatId, targetId), { method: "POST", token, body });

    assert.equal((await toggle({ emoji: "👍" }, null)).status, 401);
    assert.equal(
      (
        await request(
          `/conversations/not-a-uuid/messages/${messageId}/reactions`,
          { method: "POST", token: ownerToken, body: { emoji: "👍" } },
        )
      ).status,
      400,
    );
    assert.equal((await toggle({ emoji: "👍" }, ownerToken, reactionChat.id, "bad")).status, 400);
    for (const body of [
      {},
      { emoji: "" },
      { emoji: "🤡" },
      { emoji: "👍", clientNonce: "short" },
      { emoji: "👍", clientNonce: "contains spaces" },
      { emoji: "👍", unexpected: true },
    ]) {
      const response = await toggle(body);
      assert.equal(response.status, 400, JSON.stringify(response.body));
    }
    assert.equal(await prisma.messageReaction.count(), 0);

    const nonce = `reaction-${randomUUID()}`;
    const added = await toggle({ emoji: "👍", clientNonce: nonce });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.conversationId, reactionChat.id);
    assert.equal(added.body.messageId, messageId);
    assert.equal(added.body.changed, true);
    assert.equal(added.body.active, true);
    assert.equal(added.body.deduplicated, false);
    assert.match(added.body.outboxEventId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(added.body.reactions, [{ emoji: "👍", count: 1, mine: true }]);
    const targetAudit = {
      tenantId: tenant.id,
      resourceType: "message",
      resourceId: messageId,
      action: { in: ["message.reaction.add", "message.reaction.remove"] },
    };
    const targetOutbox = {
      tenantId: tenant.id,
      aggregateType: "chat",
      aggregateId: reactionChat.id,
      eventType: {
        in: ["chat.message.reaction.added.v1", "chat.message.reaction.removed.v1"],
      },
    };
    assert.equal(await prisma.auditLog.count({ where: targetAudit }), 1);
    assert.equal(await prisma.outboxEvent.count({ where: targetOutbox }), 1);

    const replay = await toggle({ emoji: "👍", clientNonce: nonce });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.changed, false);
    assert.equal(replay.body.active, true);
    assert.equal(replay.body.deduplicated, true);
    assert.equal(replay.body.outboxEventId, added.body.outboxEventId);
    assert.deepEqual(replay.body.reactions, added.body.reactions);
    assert.equal(await prisma.auditLog.count({ where: targetAudit }), 1);
    assert.equal(await prisma.outboxEvent.count({ where: targetOutbox }), 1);
    assert.equal(
      await prisma.messageReaction.count({
        where: { tenantId: tenant.id, messageId },
      }),
      1,
    );

    const conflict = await toggle({ emoji: "❤️", clientNonce: nonce });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, "IDEMPOTENCY_KEY_REUSED");
    const operationKey = {
      tenantId: tenant.id,
      actorId: user.id,
      scope: `reaction.toggle:${messageId}`,
      clientNonce: nonce,
    };
    await prisma.operationRequest.update({
      where: { tenantId_actorId_scope_clientNonce: operationKey },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expiredReplay = await toggle({ emoji: "👍", clientNonce: nonce });
    assert.equal(expiredReplay.status, 201, JSON.stringify(expiredReplay.body));
    assert.equal(expiredReplay.body.changed, true);
    assert.equal(expiredReplay.body.active, false);
    assert.equal(expiredReplay.body.deduplicated, false);
    assert.notEqual(expiredReplay.body.outboxEventId, added.body.outboxEventId);
    assert.deepEqual(expiredReplay.body.reactions, []);
    const replacementOperation = await prisma.operationRequest.findUniqueOrThrow({
      where: { tenantId_actorId_scope_clientNonce: operationKey },
    });
    assert.match(replacementOperation.requestHash, /^[a-f0-9]{64}$/);
    assert.ok(replacementOperation.expiresAt > new Date());

    assert.equal((await toggle({ emoji: "👍" })).status, 201);
    const memberAdded = await toggle({ emoji: "👍" }, memberToken);
    assert.equal(memberAdded.status, 201, JSON.stringify(memberAdded.body));
    assert.deepEqual(memberAdded.body.reactions, [{ emoji: "👍", count: 2, mine: true }]);
    assert.equal((await toggle({ emoji: "❤️" })).status, 201);

    const history = await request(`/chats/${reactionChat.id}/messages?limit=20`, {
      token: ownerToken,
    });
    assert.equal(history.status, 200);
    const historyTarget = history.body.items.find((item) => item.id === messageId);
    assert.equal(historyTarget.reactions.length, 2);
    assert.deepEqual(
      historyTarget.reactions.find((item) => item.emoji === "👍"),
      { emoji: "👍", count: 2, mine: true },
    );
    assert.deepEqual(
      historyTarget.reactions.find((item) => item.emoji === "❤️"),
      { emoji: "❤️", count: 1, mine: true },
    );
    assert.deepEqual(
      historyTarget.reactions.map((item) => item.emoji),
      historyTarget.reactions.map((item) => item.emoji).sort((a, b) => a.localeCompare(b)),
    );
    const memberHistory = await request(`/chats/${reactionChat.id}/messages?limit=20`, {
      token: memberToken,
    });
    const memberTarget = memberHistory.body.items.find((item) => item.id === messageId);
    assert.equal(memberTarget.reactions.find((item) => item.emoji === "👍").mine, true);
    assert.equal(memberTarget.reactions.find((item) => item.emoji === "❤️").mine, false);

    const summaries = await request("/chats", { token: ownerToken });
    assert.equal(summaries.status, 200);
    const summary = summaries.body.find((item) => item.id === reactionChat.id);
    assert.equal(summary.lastMessage.id, messageId);
    assert.deepEqual(summary.lastMessage.reactions, historyTarget.reactions);
    const messageReplay = await request(`/chats/${reactionChat.id}/messages`, {
      method: "POST",
      token: ownerToken,
      body: messageBody,
    });
    assert.equal(messageReplay.status, 201);
    assert.equal(messageReplay.body.id, messageId);
    assert.deepEqual(messageReplay.body.reactions, historyTarget.reactions);

    const ownerRemoved = await toggle({ emoji: "👍" });
    assert.equal(ownerRemoved.status, 201);
    assert.equal(ownerRemoved.body.active, false);
    assert.deepEqual(ownerRemoved.body.reactions.find((item) => item.emoji === "👍"), {
      emoji: "👍",
      count: 1,
      mine: false,
    });

    const racing = await Promise.all(
      Array.from({ length: 4 }, () => toggle({ emoji: "👀" })),
    );
    for (const response of racing) {
      assert.equal(response.status, 201, JSON.stringify(response.body));
      assert.equal(response.body.changed, true);
    }
    assert.equal(
      await prisma.messageReaction.count({
        where: { tenantId: tenant.id, messageId, emoji: "👀" },
      }),
      0,
    );
    assert.equal(await prisma.auditLog.count({ where: targetAudit }), 10);
    assert.equal(await prisma.outboxEvent.count({ where: targetOutbox }), 10);
    const firstEvent = await prisma.outboxEvent.findUniqueOrThrow({
      where: { id: added.body.outboxEventId },
    });
    assert.equal(firstEvent.eventType, "chat.message.reaction.added.v1");
    assert.deepEqual(firstEvent.payload.payload, {
      chatId: reactionChat.id,
      messageId,
      actorId: user.id,
      emoji: "👍",
      active: true,
    });
    const expiredEvent = await prisma.outboxEvent.findUniqueOrThrow({
      where: { id: expiredReplay.body.outboxEventId },
    });
    assert.equal(expiredEvent.eventType, "chat.message.reaction.removed.v1");
    assert.equal(expiredEvent.payload.payload.active, false);

    const readOnly = await toggle(
      { emoji: "👍" },
      memberToken,
      channel.id,
      channelMessage.id,
    );
    assert.equal(readOnly.status, 403);
    assert.equal(readOnly.body.code, "POSTING_DISABLED");
    for (const targetId of [
      randomUUID(),
      deletedMessage.id,
      crossChatMessage.id,
      otherMessage.id,
    ]) {
      const response = await toggle({ emoji: "👍" }, ownerToken, reactionChat.id, targetId);
      assert.equal(response.status, 404, JSON.stringify(response.body));
      assert.equal(response.body.code, "MESSAGE_NOT_FOUND");
    }
    assert.equal(
      (await toggle({ emoji: "👍" }, memberToken, nonMemberChat.id, nonMemberMessage.id)).status,
      403,
    );
    assert.equal((await toggle({ emoji: "👍" }, otherToken)).status, 403);

    const disposableMessage = await createMessage(
      reactionChat.id,
      `Reaction message cascade ${randomUUID()}`,
    );
    assert.equal(
      (await toggle({ emoji: "🔥" }, ownerToken, reactionChat.id, disposableMessage.id)).status,
      201,
    );
    await prisma.message.delete({ where: { id: disposableMessage.id } });
    assert.equal(
      await prisma.messageReaction.count({
        where: { tenantId: tenant.id, messageId: disposableMessage.id },
      }),
      0,
    );
    const disposableChat = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Reaction chat cascade ${randomUUID()}`,
        members: { create: { userId: user.id, role: "OWNER" } },
      },
    });
    const disposableChatMessage = await createMessage(
      disposableChat.id,
      `Reaction chat cascade message ${randomUUID()}`,
    );
    assert.equal(
      (
        await toggle(
          { emoji: "🎉" },
          ownerToken,
          disposableChat.id,
          disposableChatMessage.id,
        )
      ).status,
      201,
    );
    const deletedChat = await request(`/chats/${disposableChat.id}`, {
      method: "DELETE",
      token: ownerToken,
    });
    assert.equal(deletedChat.status, 200, JSON.stringify(deletedChat.body));
    assert.equal(
      await prisma.messageReaction.count({
        where: { tenantId: tenant.id, messageId: disposableChatMessage.id },
      }),
      0,
    );
  });

  await t.test("message reports preserve validation, deduplication, audit and tenant access", async () => {
    const createReporter = async (label) => {
      const accountPassword = `Reports-${randomUUID()}-password`;
      const account = await prisma.user.create({
        data: {
          tenantId: tenant.id,
          email: `${label}-${randomUUID()}@example.test`,
          displayName: `Report ${label} ${randomUUID()}`,
          passwordHash: await argon2.hash(accountPassword),
          roles: ["EMPLOYEE"],
          status: "ACTIVE",
        },
      });
      return { account, accountPassword };
    };
    const first = await createReporter("reporter");
    const second = await createReporter("second-reporter");
    const reportChat = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Report group ${randomUUID()}`,
        members: {
          create: [
            { userId: user.id, role: "OWNER" },
            { userId: first.account.id, role: "MEMBER" },
            { userId: second.account.id, role: "MEMBER" },
          ],
        },
      },
    });
    const nonMemberChat = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Report non-member ${randomUUID()}`,
      },
    });
    const createMessage = (chatId, text, extra = {}) =>
      prisma.message.create({
        data: {
          tenantId: tenant.id,
          chatId,
          senderId: user.id,
          text,
          ...extra,
        },
      });
    const target = await createMessage(
      reportChat.id,
      `Report target ${randomUUID()}`,
    );
    const nonMemberMessage = await createMessage(
      nonMemberChat.id,
      `Report non-member message ${randomUUID()}`,
    );
    const deletedMessage = await createMessage(
      reportChat.id,
      `Report deleted message ${randomUUID()}`,
      { deletedAt: new Date() },
    );
    const login = async (emailAddress, accountPassword, organizationSlug) => {
      const response = await request("/auth/login", {
        method: "POST",
        ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
        body: {
          organizationSlug,
          email: emailAddress,
          password: accountPassword,
        },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body.tokens.accessToken;
    };
    const firstToken = await login(
      first.account.email,
      first.accountPassword,
      tenant.slug,
    );
    const secondToken = await login(
      second.account.email,
      second.accountPassword,
      tenant.slug,
    );
    const otherToken = await login(otherUser.email, password, otherTenant.slug);
    const report = (messageId, body, token = firstToken) =>
      request(`/messages/${messageId}/report`, { method: "POST", token, body });

    assert.equal((await report(target.id, { reason: "spam" }, null)).status, 401);
    assert.equal((await report("not-a-uuid", { reason: "spam" })).status, 400);
    for (const body of [
      {},
      { reason: "unknown" },
      { reason: "spam", details: "x".repeat(1001) },
      { reason: "spam", clientNonce: "short" },
      { reason: "spam", clientNonce: "contains spaces" },
      { reason: "spam", unexpected: true },
    ]) {
      const response = await report(target.id, body);
      assert.equal(response.status, 400, JSON.stringify(response.body));
    }
    assert.equal(await prisma.messageReport.count(), 0);
    for (const messageId of [randomUUID(), otherMessage.id]) {
      const response = await report(messageId, { reason: "spam" });
      assert.equal(response.status, 404, JSON.stringify(response.body));
      assert.equal(response.body.code, "MESSAGE_NOT_FOUND");
    }
    assert.equal(
      (await report(nonMemberMessage.id, { reason: "spam" })).status,
      403,
    );
    assert.equal(
      (await report(target.id, { reason: "spam" }, otherToken)).status,
      404,
    );
    const selfReport = await report(
      target.id,
      { reason: "spam" },
      session.tokens.accessToken,
    );
    assert.equal(selfReport.status, 400);
    assert.equal(selfReport.body.code, "SELF_REPORT_FORBIDDEN");

    const outboxBefore = await prisma.outboxEvent.count({
      where: { tenantId: tenant.id },
    });
    const nonce = `report-${randomUUID()}`;
    const created = await report(target.id, {
      reason: " spam ",
      details: `  Report evidence ${randomUUID()}  `,
      clientNonce: nonce,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.deduplicated, false);
    assert.match(created.body.report.id, /^report_[0-9a-f-]{36}$/);
    assert.equal(created.body.report.conversationId, reportChat.id);
    assert.equal(created.body.report.messageId, target.id);
    assert.equal(created.body.report.reporterId, first.account.id);
    assert.equal(created.body.report.reason, "spam");
    assert.match(created.body.report.details, /^Report evidence /);
    assert.equal(created.body.report.status, "open");
    assert.equal(created.body.report.resolution, null);
    assert.equal(created.body.report.reviewedBy, null);
    assert.equal(created.body.report.resolvedAt, null);
    assert.equal(created.body.report.clientNonce, nonce);
    assert.equal(created.body.report.tenantId, undefined);
    assert.ok(created.body.report.createdAt);
    assert.equal(created.body.report.updatedAt, created.body.report.createdAt);
    assert.equal(
      await prisma.outboxEvent.count({ where: { tenantId: tenant.id } }),
      outboxBefore,
    );
    const reportAudit = {
      tenantId: tenant.id,
      action: "message.report",
      resourceType: "message_report",
      resourceId: created.body.report.id,
    };
    assert.equal(await prisma.auditLog.count({ where: reportAudit }), 1);

    const replay = await report(target.id, {
      reason: "spam",
      details: created.body.report.details,
      clientNonce: `different-${randomUUID()}`,
    });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.deduplicated, true);
    assert.deepEqual(replay.body.report, created.body.report);
    assert.equal(await prisma.auditLog.count({ where: reportAudit }), 1);
    for (const body of [
      { reason: "harassment", details: created.body.report.details },
      { reason: "spam", details: "Changed evidence" },
    ]) {
      const conflict = await report(target.id, body);
      assert.equal(conflict.status, 409);
      assert.equal(conflict.body.code, "REPORT_ALREADY_EXISTS");
    }

    const secondReport = await report(
      target.id,
      { reason: "other" },
      secondToken,
    );
    assert.equal(secondReport.status, 201, JSON.stringify(secondReport.body));
    assert.equal(secondReport.body.report.details, null);
    assert.equal(
      await prisma.messageReport.count({
        where: { tenantId: tenant.id, messageId: target.id },
      }),
      2,
    );

    const deletedReport = await report(deletedMessage.id, { reason: "sensitive" });
    assert.equal(deletedReport.status, 201, JSON.stringify(deletedReport.body));

    const concurrentMessage = await createMessage(
      reportChat.id,
      `Concurrent report target ${randomUUID()}`,
    );
    const concurrentNonce = `parallel-${randomUUID()}`;
    const concurrent = await Promise.all(
      Array.from({ length: 4 }, () =>
        report(
          concurrentMessage.id,
          { reason: "data_leak", clientNonce: concurrentNonce },
          secondToken,
        ),
      ),
    );
    assert.equal(concurrent.filter((item) => item.status === 201).length, 1);
    assert.equal(concurrent.filter((item) => item.status === 200).length, 3);
    assert.equal(new Set(concurrent.map((item) => item.body.report.id)).size, 1);
    assert.equal(
      await prisma.messageReport.count({
        where: { tenantId: tenant.id, messageId: concurrentMessage.id },
      }),
      1,
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          action: "message.report",
          resourceType: "message_report",
          resourceId: concurrent[0].body.report.id,
        },
      }),
      1,
    );
    await assert.rejects(
      prisma.user.delete({ where: { id: second.account.id } }),
      { code: "P2003" },
    );

    const disposableChat = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Report cascade ${randomUUID()}`,
        members: {
          create: [
            { userId: user.id, role: "OWNER" },
            { userId: first.account.id, role: "MEMBER" },
          ],
        },
      },
    });
    const disposableMessage = await createMessage(
      disposableChat.id,
      `Report cascade message ${randomUUID()}`,
    );
    assert.equal(
      (await report(disposableMessage.id, { reason: "spam" })).status,
      201,
    );
    const deletedChat = await request(`/chats/${disposableChat.id}`, {
      method: "DELETE",
      token: session.tokens.accessToken,
    });
    assert.equal(deletedChat.status, 200, JSON.stringify(deletedChat.body));
    assert.equal(
      await prisma.messageReport.count({
        where: { tenantId: tenant.id, conversationId: disposableChat.id },
      }),
      0,
    );
  });

  await t.test("admin report review preserves pagination, tenant access and atomic audit", async () => {
    const memberPassword = `Admin-review-${randomUUID()}-password`;
    const member = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `admin-review-member-${randomUUID()}@example.test`,
        displayName: `Admin review reporter ${randomUUID()}`,
        passwordHash: await argon2.hash(memberPassword),
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const reviewChat = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Admin review group ${randomUUID()}`,
        members: {
          create: [
            { userId: user.id, role: "OWNER" },
            { userId: member.id, role: "MEMBER" },
          ],
        },
      },
    });
    const messages = [];
    const reports = [];
    const baseTime = Date.now() - 60_000;
    for (let index = 0; index < 3; index += 1) {
      const message = await prisma.message.create({
        data: {
          tenantId: tenant.id,
          chatId: reviewChat.id,
          senderId: user.id,
          text: `Admin review message ${index} ${randomUUID()}`,
        },
      });
      messages.push(message);
      const createdAt = new Date(baseTime + index * 1_000);
      reports.push(
        await prisma.messageReport.create({
          data: {
            id: `report_${randomUUID()}`,
            tenantId: tenant.id,
            conversationId: reviewChat.id,
            messageId: message.id,
            reporterId: member.id,
            reason: "harassment",
            details: `Admin review evidence ${index} ${randomUUID()}`,
            status: index === 2 ? "reviewing" : "open",
            createdAt,
            updatedAt: createdAt,
          },
        }),
      );
    }
    const crossTenantReport = await prisma.messageReport.create({
      data: {
        id: `report_${randomUUID()}`,
        tenantId: otherTenant.id,
        conversationId: otherChat.id,
        messageId: otherMessage.id,
        reporterId: otherUser.id,
        reason: "harassment",
        details: `Cross tenant review ${randomUUID()}`,
      },
    });
    const login = async (emailAddress, accountPassword, organizationSlug) => {
      const response = await request("/auth/login", {
        method: "POST",
        ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
        body: {
          organizationSlug,
          email: emailAddress,
          password: accountPassword,
        },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body.tokens.accessToken;
    };
    const memberToken = await login(member.email, memberPassword, tenant.slug);
    const otherAdminToken = await login(
      otherUser.email,
      password,
      otherTenant.slug,
    );
    const list = (query = "", token = session.tokens.accessToken) =>
      request(`/admin/reports${query}`, { token });
    const review = (reportId, body, token = session.tokens.accessToken) =>
      request(`/admin/reports/${reportId}`, { method: "PATCH", token, body });

    assert.equal((await list("", null)).status, 401);
    assert.equal((await review(reports[0].id, { status: "reviewing" }, null)).status, 401);
    assert.equal((await list("", memberToken)).status, 403);
    assert.equal(
      (await review(reports[0].id, { status: "reviewing" }, memberToken)).status,
      403,
    );
    for (const query of [
      "?status=unknown",
      "?reason=unknown",
      "?cursor=not-a-cursor",
      "?limit=0",
      "?limit=101",
      "?limit=1.5",
      "?limit=abc",
    ]) {
      const response = await list(query);
      assert.equal(response.status, 400, `${query}: ${JSON.stringify(response.body)}`);
    }
    assert.equal((await review("invalid.report", { status: "resolved" })).status, 400);
    for (const body of [
      {},
      { status: "open" },
      { status: "unknown" },
      { status: "resolved", resolution: "x".repeat(1001) },
      { status: "resolved", unexpected: true },
    ]) {
      const response = await review(reports[0].id, body);
      assert.equal(response.status, 400, JSON.stringify(response.body));
    }
    for (const reportId of [`report_${randomUUID()}`, crossTenantReport.id]) {
      const response = await review(reportId, { status: "resolved" });
      assert.equal(response.status, 404, JSON.stringify(response.body));
      assert.equal(response.body.code, "REPORT_NOT_FOUND");
    }
    const crossTenantReview = await review(
      reports[0].id,
      { status: "resolved" },
      otherAdminToken,
    );
    assert.equal(crossTenantReview.status, 404);
    assert.equal(crossTenantReview.body.code, "REPORT_NOT_FOUND");

    const outboxBefore = await prisma.outboxEvent.count({
      where: { tenantId: tenant.id },
    });
    const all = await list("?limit=100");
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.ok(all.body.reports.some((report) => report.id === reports[0].id));
    assert.ok(!all.body.reports.some((report) => report.id === crossTenantReport.id));
    const listed = all.body.reports.find((report) => report.id === reports[0].id);
    assert.deepEqual(
      Object.keys(listed).sort(),
      [
        "createdAt",
        "details",
        "id",
        "message",
        "reason",
        "reporter",
        "resolution",
        "resolvedAt",
        "status",
        "updatedAt",
      ].sort(),
    );
    assert.deepEqual(
      Object.keys(listed.message).sort(),
      ["body", "conversationId", "createdAt", "id", "senderId"].sort(),
    );
    assert.deepEqual(
      Object.keys(listed.reporter).sort(),
      ["displayName", "email", "id"].sort(),
    );
    assert.equal(listed.message.body, messages[0].text);
    assert.equal(listed.message.conversationId, reviewChat.id);
    assert.equal(listed.message.senderId, user.id);
    assert.equal(listed.reporter.id, member.id);
    assert.equal(listed.reporter.displayName, member.displayName);
    assert.equal(listed.reporter.email, member.email);
    assert.equal(listed.tenantId, undefined);
    assert.equal(listed.reporterId, undefined);
    assert.equal(listed.clientNonce, undefined);
    assert.equal(listed.reviewedBy, undefined);

    const otherTenantList = await list(
      "?reason=harassment&limit=100",
      otherAdminToken,
    );
    assert.equal(otherTenantList.status, 200);
    assert.deepEqual(
      otherTenantList.body.reports.map((report) => report.id),
      [crossTenantReport.id],
    );

    const firstPage = await list("?reason=harassment&limit=2");
    assert.equal(firstPage.status, 200, JSON.stringify(firstPage.body));
    assert.deepEqual(
      firstPage.body.reports.map((report) => report.id),
      [reports[2].id, reports[1].id],
    );
    assert.ok(firstPage.body.cursor);
    const secondPage = await list(
      `?reason=harassment&limit=2&cursor=${encodeURIComponent(firstPage.body.cursor)}`,
    );
    assert.equal(secondPage.status, 200, JSON.stringify(secondPage.body));
    assert.deepEqual(
      secondPage.body.reports.map((report) => report.id),
      [reports[0].id],
    );
    assert.equal(secondPage.body.cursor, null);
    const openPage = await list("?reason=harassment&status=open&limit=100");
    assert.deepEqual(
      openPage.body.reports.map((report) => report.id),
      [reports[1].id, reports[0].id],
    );
    const reviewingPage = await list(
      "?reason=harassment&status=reviewing&limit=100",
    );
    assert.deepEqual(
      reviewingPage.body.reports.map((report) => report.id),
      [reports[2].id],
    );

    const reviewing = await review(reports[0].id, { status: "reviewing" });
    assert.equal(reviewing.status, 200, JSON.stringify(reviewing.body));
    assert.equal(reviewing.body.report.status, "reviewing");
    assert.equal(reviewing.body.report.resolution, null);
    assert.equal(reviewing.body.report.resolvedAt, null);
    let stored = await prisma.messageReport.findUniqueOrThrow({
      where: { id: reports[0].id },
    });
    assert.equal(stored.reviewedBy, user.id);
    assert.equal(stored.resolvedAt, null);
    let audits = await prisma.auditLog.findMany({
      where: {
        tenantId: tenant.id,
        action: "admin.report.update",
        resourceType: "message_report",
        resourceId: reports[0].id,
      },
    });
    assert.equal(audits.length, 1);
    assert.equal(audits[0].metadata.before, "open");
    assert.equal(audits[0].metadata.after, "reviewing");
    assert.equal(typeof audits[0].metadata.requestId, "string");
    assert.ok(audits[0].metadata.requestId.length > 0);

    const repeated = await review(reports[0].id, { status: "reviewing" });
    assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
    audits = await prisma.auditLog.findMany({
      where: {
        tenantId: tenant.id,
        action: "admin.report.update",
        resourceType: "message_report",
        resourceId: reports[0].id,
      },
      orderBy: { occurredAt: "asc" },
    });
    assert.equal(audits.length, 2);
    assert.equal(audits[1].metadata.before, "reviewing");
    assert.equal(audits[1].metadata.after, "reviewing");

    const resolved = await review(reports[1].id, { status: "resolved" });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    assert.equal(resolved.body.report.status, "resolved");
    assert.equal(resolved.body.report.resolution, "Решение принято администратором");
    assert.ok(resolved.body.report.resolvedAt);
    stored = await prisma.messageReport.findUniqueOrThrow({
      where: { id: reports[1].id },
    });
    assert.equal(stored.reviewedBy, user.id);
    assert.ok(stored.resolvedAt);
    const resolvedAudit = await prisma.auditLog.findFirstOrThrow({
      where: {
        tenantId: tenant.id,
        action: "admin.report.update",
        resourceType: "message_report",
        resourceId: reports[1].id,
      },
    });
    assert.equal(resolvedAudit.metadata.before, "open");
    assert.equal(resolvedAudit.metadata.after, "resolved");

    const customResolution = `Custom dismissal ${randomUUID()}`;
    const dismissed = await review(reports[2].id, {
      status: "dismissed",
      resolution: `  ${customResolution}  `,
    });
    assert.equal(dismissed.status, 200, JSON.stringify(dismissed.body));
    assert.equal(dismissed.body.report.status, "dismissed");
    assert.equal(dismissed.body.report.resolution, customResolution);
    assert.ok(dismissed.body.report.resolvedAt);
    const dismissedAudit = await prisma.auditLog.findFirstOrThrow({
      where: {
        tenantId: tenant.id,
        action: "admin.report.update",
        resourceType: "message_report",
        resourceId: reports[2].id,
      },
    });
    assert.equal(dismissedAudit.metadata.before, "reviewing");
    assert.equal(dismissedAudit.metadata.after, "dismissed");

    const parallelInputs = [
      { status: "reviewing" },
      { status: "resolved", resolution: `Parallel resolved ${randomUUID()}` },
      {
        status: "dismissed",
        resolution: `  Parallel dismissed ${randomUUID()}  `,
      },
      { status: "reviewing", resolution: null },
    ];
    const parallel = await Promise.all(
      parallelInputs.map((body) => review(reports[2].id, body)),
    );
    assert.ok(
      parallel.every((response) => response.status === 200),
      JSON.stringify(parallel.map((response) => response.body)),
    );
    stored = await prisma.messageReport.findUniqueOrThrow({
      where: { id: reports[2].id },
    });
    assert.ok(parallelInputs.some((input) => input.status === stored.status));
    assert.equal(stored.reviewedBy, user.id);
    if (stored.status === "reviewing") {
      assert.equal(stored.resolution, null);
      assert.equal(stored.resolvedAt, null);
    } else {
      assert.ok(stored.resolution);
      assert.ok(stored.resolvedAt);
    }
    audits = await prisma.auditLog.findMany({
      where: {
        tenantId: tenant.id,
        action: "admin.report.update",
        resourceType: "message_report",
        resourceId: reports[2].id,
      },
    });
    assert.equal(audits.length, 5);
    assert.ok(audits.every((audit) => typeof audit.metadata.requestId === "string"));
    const remainingAfter = audits.map((audit) => audit.metadata.after);
    const finalIndex = remainingAfter.indexOf(stored.status);
    assert.ok(finalIndex >= 0);
    remainingAfter.splice(finalIndex, 1);
    assert.deepEqual(
      audits.map((audit) => audit.metadata.before).sort(),
      ["reviewing", ...remainingAfter].sort(),
    );
    assert.equal(
      await prisma.outboxEvent.count({ where: { tenantId: tenant.id } }),
      outboxBefore,
    );
  });

  await t.test("admin audit list preserves filters, pagination and tenant isolation", async () => {
    const memberPassword = `Admin-audit-${randomUUID()}-password`;
    const member = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `admin-audit-member-${randomUUID()}@example.test`,
        displayName: `Admin audit member ${randomUUID()}`,
        passwordHash: await argon2.hash(memberPassword),
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const action = `admin.audit.fixture.${randomUUID()}`;
    const baseTime = Date.now() - 30_000;
    const entries = [];
    for (let index = 0; index < 3; index += 1) {
      entries.push(
        await prisma.auditLog.create({
          data: {
            tenantId: tenant.id,
            actorId: index === 0 ? user.id : index === 1 ? member.id : null,
            action,
            resourceType: index === 1 ? "message" : "message_report",
            resourceId:
              index === 2 ? null : `audit-resource-${index}-${randomUUID()}`,
            metadata: {
              fixture: marker,
              sequence: index,
              nested: { safe: true },
            },
            occurredAt: new Date(baseTime + index * 1_000),
          },
        }),
      );
    }
    const crossTenantEntry = await prisma.auditLog.create({
      data: {
        tenantId: otherTenant.id,
        actorId: otherUser.id,
        action,
        resourceType: "message_report",
        resourceId: `cross-tenant-${randomUUID()}`,
        metadata: { fixture: marker, crossTenant: true },
      },
    });
    const login = async (emailAddress, accountPassword, organizationSlug) => {
      const response = await request("/auth/login", {
        method: "POST",
        ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
        body: {
          organizationSlug,
          email: emailAddress,
          password: accountPassword,
        },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body.tokens.accessToken;
    };
    const memberToken = await login(member.email, memberPassword, tenant.slug);
    const otherAdminToken = await login(
      otherUser.email,
      password,
      otherTenant.slug,
    );
    const list = (query = "", token = session.tokens.accessToken) =>
      request(`/admin/audit${query}`, { token });

    assert.equal((await list("", null)).status, 401);
    assert.equal((await list("", memberToken)).status, 403);
    for (const query of [
      `?action=${"x".repeat(101)}`,
      "?action=%20%20",
      "?actorId=not-a-uuid",
      "?cursor=not-a-cursor",
      "?limit=0",
      "?limit=101",
      "?limit=1.5",
      "?unexpected=true",
    ]) {
      const response = await list(query);
      assert.equal(response.status, 400, `${query}: ${JSON.stringify(response.body)}`);
    }

    const all = await list(`?action=${action}&limit=100`);
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.deepEqual(
      all.body.entries.map((entry) => entry.id),
      [entries[2].id, entries[1].id, entries[0].id],
    );
    assert.ok(!all.body.entries.some((entry) => entry.id === crossTenantEntry.id));
    assert.equal(all.body.cursor, null);
    for (const entry of all.body.entries) {
      assert.deepEqual(
        Object.keys(entry).sort(),
        [
          "action",
          "actorEmail",
          "actorId",
          "actorName",
          "conversationId",
          "entityId",
          "entityType",
          "id",
          "metadata",
          "occurredAt",
        ].sort(),
      );
      assert.equal(entry.tenantId, undefined);
      assert.equal(entry.ipAddress, undefined);
      assert.equal(entry.userAgent, undefined);
      assert.equal(entry.conversationId, null);
      assert.equal(entry.metadata.fixture, marker);
      assert.deepEqual(entry.metadata.nested, { safe: true });
    }
    assert.equal(all.body.entries[2].actorId, user.id);
    assert.equal(all.body.entries[2].actorName, user.displayName);
    assert.equal(all.body.entries[2].actorEmail, user.email);
    assert.equal(all.body.entries[2].entityType, "message_report");
    assert.equal(all.body.entries[2].entityId, entries[0].resourceId);
    assert.equal(all.body.entries[2].metadata.sequence, 0);
    assert.equal(all.body.entries[1].actorId, member.id);
    assert.equal(all.body.entries[1].actorName, member.displayName);
    assert.equal(all.body.entries[1].actorEmail, member.email);
    assert.equal(all.body.entries[1].entityType, "message");
    assert.equal(all.body.entries[0].actorId, null);
    assert.equal(all.body.entries[0].actorName, null);
    assert.equal(all.body.entries[0].actorEmail, null);
    assert.equal(all.body.entries[0].entityId, null);

    const firstPage = await list(`?action=${action}&limit=2`);
    assert.equal(firstPage.status, 200, JSON.stringify(firstPage.body));
    assert.deepEqual(
      firstPage.body.entries.map((entry) => entry.id),
      [entries[2].id, entries[1].id],
    );
    assert.ok(firstPage.body.cursor);
    const secondPage = await list(
      `?action=${action}&limit=2&cursor=${encodeURIComponent(firstPage.body.cursor)}`,
    );
    assert.equal(secondPage.status, 200, JSON.stringify(secondPage.body));
    assert.deepEqual(
      secondPage.body.entries.map((entry) => entry.id),
      [entries[0].id],
    );
    assert.equal(secondPage.body.cursor, null);

    for (const [actorId, expectedId] of [
      [user.id, entries[0].id],
      [member.id, entries[1].id],
    ]) {
      const filtered = await list(`?action=${action}&actorId=${actorId}`);
      assert.equal(filtered.status, 200, JSON.stringify(filtered.body));
      assert.deepEqual(
        filtered.body.entries.map((entry) => entry.id),
        [expectedId],
      );
    }
    const missingActor = await list(`?action=${action}&actorId=${randomUUID()}`);
    assert.deepEqual(missingActor.body.entries, []);
    const otherTenantList = await list(`?action=${action}`, otherAdminToken);
    assert.equal(otherTenantList.status, 200);
    assert.deepEqual(
      otherTenantList.body.entries.map((entry) => entry.id),
      [crossTenantEntry.id],
    );
  });

  await t.test("admin users list preserves filters, pagination and tenant isolation", async () => {
    const memberPassword = `Admin-users-${randomUUID()}-password`;
    const passwordHash = await argon2.hash(memberPassword);
    const query = `Admin users ${marker}`;
    const baseTime = Date.now() - 30_000;
    const fixtures = [];
    for (const [index, data] of [
      {
        displayName: `${query} Alpha`,
        email: `admin-users-alpha-${marker}@example.test`,
        roles: ["SUPPORT"],
        status: "ACTIVE",
        avatarUrl: "https://example.test/admin-user-avatar.png",
        lastSeenAt: new Date(baseTime - 1_000),
      },
      {
        displayName: `${query} Suspended`,
        email: `admin-users-suspended-${marker}@example.test`,
        roles: ["EMPLOYEE"],
        status: "SUSPENDED",
        avatarUrl: null,
        lastSeenAt: null,
      },
      {
        displayName: `${query} Invited`,
        email: `admin-users-invited-${marker}@example.test`,
        roles: ["ADMIN", "EMPLOYEE"],
        status: "INVITED",
        avatarUrl: null,
        lastSeenAt: null,
      },
    ].entries()) {
      fixtures.push(
        await prisma.user.create({
          data: {
            tenantId: tenant.id,
            passwordHash,
            createdAt: new Date(baseTime + index * 1_000),
            ...data,
          },
        }),
      );
    }
    const crossTenantUser = await prisma.user.create({
      data: {
        tenantId: otherTenant.id,
        email: `admin-users-cross-${marker}@example.test`,
        displayName: `${query} Cross tenant`,
        passwordHash,
        roles: ["ADMIN"],
        status: "ACTIVE",
      },
    });
    const login = async (emailAddress, accountPassword, organizationSlug) => {
      const response = await request("/auth/login", {
        method: "POST",
        ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
        body: {
          organizationSlug,
          email: emailAddress,
          password: accountPassword,
        },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body.tokens.accessToken;
    };
    const memberToken = await login(
      fixtures[0].email,
      memberPassword,
      tenant.slug,
    );
    const otherAdminToken = await login(
      otherUser.email,
      password,
      otherTenant.slug,
    );
    const list = (suffix = "", token = session.tokens.accessToken) =>
      request(`/admin/users${suffix}`, { token });

    assert.equal((await list("", null)).status, 401);
    assert.equal((await list("", memberToken)).status, 403);
    for (const suffix of [
      `?q=${"x".repeat(101)}`,
      "?role=member",
      "?status=active",
      "?cursor=not-a-cursor",
      "?limit=0",
      "?limit=101",
      "?limit=1.5",
      "?unexpected=true",
    ]) {
      const response = await list(suffix);
      assert.equal(response.status, 400, `${suffix}: ${JSON.stringify(response.body)}`);
    }

    const encodedQuery = encodeURIComponent(query);
    const all = await list(`?q=${encodedQuery}&limit=100`);
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.deepEqual(
      all.body.users.map((entry) => entry.id),
      [fixtures[2].id, fixtures[1].id, fixtures[0].id],
    );
    assert.ok(!all.body.users.some((entry) => entry.id === crossTenantUser.id));
    assert.equal(all.body.cursor, null);
    for (const entry of all.body.users) {
      assert.deepEqual(
        Object.keys(entry).sort(),
        [
          "avatarUrl",
          "createdAt",
          "displayName",
          "email",
          "id",
          "lastSeenAt",
          "roles",
          "status",
          "updatedAt",
        ].sort(),
      );
      assert.equal(entry.tenantId, undefined);
      assert.equal(entry.passwordHash, undefined);
      assert.equal(entry.tokenVersion, undefined);
    }
    assert.deepEqual(all.body.users[2].roles, ["SUPPORT"]);
    assert.equal(all.body.users[2].status, "ACTIVE");
    assert.equal(all.body.users[2].avatarUrl, fixtures[0].avatarUrl);
    assert.equal(
      all.body.users[2].lastSeenAt,
      fixtures[0].lastSeenAt.toISOString(),
    );
    assert.deepEqual(all.body.users[0].roles, ["ADMIN", "EMPLOYEE"]);
    assert.equal(all.body.users[0].status, "INVITED");
    assert.equal(all.body.users[0].lastSeenAt, null);

    const roleFiltered = await list(`?q=${encodedQuery}&role=SUPPORT`);
    assert.equal(roleFiltered.status, 200, JSON.stringify(roleFiltered.body));
    assert.deepEqual(
      roleFiltered.body.users.map((entry) => entry.id),
      [fixtures[0].id],
    );
    const statusFiltered = await list(`?q=${encodedQuery}&status=SUSPENDED`);
    assert.equal(statusFiltered.status, 200, JSON.stringify(statusFiltered.body));
    assert.deepEqual(
      statusFiltered.body.users.map((entry) => entry.id),
      [fixtures[1].id],
    );
    const emailFiltered = await list(
      `?q=${encodeURIComponent(fixtures[0].email.toUpperCase())}`,
    );
    assert.equal(emailFiltered.status, 200, JSON.stringify(emailFiltered.body));
    assert.deepEqual(
      emailFiltered.body.users.map((entry) => entry.id),
      [fixtures[0].id],
    );

    const firstPage = await list(`?q=${encodedQuery}&limit=2`);
    assert.equal(firstPage.status, 200, JSON.stringify(firstPage.body));
    assert.deepEqual(
      firstPage.body.users.map((entry) => entry.id),
      [fixtures[2].id, fixtures[1].id],
    );
    assert.ok(firstPage.body.cursor);
    const secondPage = await list(
      `?q=${encodedQuery}&limit=2&cursor=${encodeURIComponent(firstPage.body.cursor)}`,
    );
    assert.equal(secondPage.status, 200, JSON.stringify(secondPage.body));
    assert.deepEqual(
      secondPage.body.users.map((entry) => entry.id),
      [fixtures[0].id],
    );
    assert.equal(secondPage.body.cursor, null);

    const otherTenantList = await list(`?q=${encodedQuery}`, otherAdminToken);
    assert.equal(otherTenantList.status, 200, JSON.stringify(otherTenantList.body));
    assert.deepEqual(
      otherTenantList.body.users.map((entry) => entry.id),
      [crossTenantUser.id],
    );
  });

  await t.test("admin user update preserves RBAC, owner safety, audit and session revocation", async () => {
    const accountPassword = `Admin-update-${randomUUID()}-password`;
    const passwordHash = await argon2.hash(accountPassword);
    const createAccount = (data, tenantId = tenant.id) =>
      prisma.user.create({
        data: { tenantId, passwordHash, ...data },
      });
    const target = await createAccount({
      email: `admin-update-target-${randomUUID()}@example.test`,
      displayName: "Admin update target",
      roles: ["EMPLOYEE"],
      status: "ACTIVE",
    });
    const administrator = await createAccount({
      email: `admin-update-admin-${randomUUID()}@example.test`,
      displayName: "Admin update administrator",
      roles: ["ADMIN"],
      status: "ACTIVE",
    });
    const secondEmployee = await createAccount({
      email: `admin-update-employee-${randomUUID()}@example.test`,
      displayName: "Admin update second employee",
      roles: ["EMPLOYEE"],
      status: "ACTIVE",
    });
    const privilegedTarget = await createAccount({
      email: `admin-update-privileged-${randomUUID()}@example.test`,
      displayName: "Admin update privileged target",
      roles: ["ADMIN"],
      status: "ACTIVE",
    });
    const login = async (
      account,
      organizationSlug = tenant.slug,
      passwordOverride = accountPassword,
    ) => {
      const response = await request("/auth/login", {
        method: "POST",
        ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
        body: {
          organizationSlug,
          email: account.email,
          password: passwordOverride,
        },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body;
    };
    const targetSession = await login(target);
    const adminToken = (await login(administrator)).tokens.accessToken;
    const update = (userId, body, token = session.tokens.accessToken) =>
      request(`/admin/users/${userId}`, { method: "PATCH", token, body });

    assert.equal((await update(target.id, { status: "SUSPENDED" }, null)).status, 401);
    assert.equal(
      (await update(target.id, { status: "SUSPENDED" }, targetSession.tokens.accessToken)).status,
      403,
    );
    assert.equal((await update(user.id, { status: "SUSPENDED" })).status, 409);
    assert.equal((await update(user.id, { status: "SUSPENDED" })).body.code, "SELF_ADMIN_CHANGE_FORBIDDEN");
    assert.equal((await update("not-a-uuid", { status: "SUSPENDED" })).status, 400);
    assert.equal((await update(randomUUID(), { status: "SUSPENDED" })).status, 404);
    assert.equal((await update(otherUser.id, { status: "SUSPENDED" })).status, 404);
    for (const body of [
      {},
      { roles: [] },
      { roles: ["EMPLOYEE", "EMPLOYEE"] },
      { roles: ["member"] },
      { status: "INVITED" },
      { status: "active" },
      { status: "ACTIVE", unexpected: true },
    ]) {
      const response = await update(target.id, body);
      assert.equal(response.status, 400, JSON.stringify(response.body));
    }

    const initialVersion = (await prisma.user.findUniqueOrThrow({
      where: { id: target.id },
      select: { tokenVersion: true },
    })).tokenVersion;
    const suspended = await update(target.id, { status: "SUSPENDED" }, adminToken);
    assert.equal(suspended.status, 200, JSON.stringify(suspended.body));
    assert.equal(suspended.body.user.status, "SUSPENDED");
    assert.deepEqual(suspended.body.user.roles, ["EMPLOYEE"]);
    assert.equal(suspended.body.user.passwordHash, undefined);
    assert.equal(suspended.body.user.tokenVersion, undefined);
    assert.equal(
      (await prisma.user.findUniqueOrThrow({
        where: { id: target.id },
        select: { tokenVersion: true },
      })).tokenVersion,
      initialVersion + 1,
    );
    assert.equal(
      await prisma.refreshToken.count({
        where: { userId: target.id, revokedAt: null },
      }),
      0,
    );
    assert.equal(
      (await request("/auth/me", { token: targetSession.tokens.accessToken })).status,
      401,
    );
    const suspendedLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: tenant.slug,
        email: target.email,
        password: accountPassword,
      },
    });
    assert.equal(suspendedLogin.status, 401);

    const restored = await update(target.id, {
      roles: ["SUPPORT"],
      status: "ACTIVE",
    });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal(restored.body.user.status, "ACTIVE");
    assert.deepEqual(restored.body.user.roles, ["SUPPORT"]);
    assert.equal(
      (await prisma.user.findUniqueOrThrow({
        where: { id: target.id },
        select: { tokenVersion: true },
      })).tokenVersion,
      initialVersion + 2,
    );
    const restoredSession = await login(target);
    assert.deepEqual(restoredSession.user.roles, ["SUPPORT"]);

    const versionBeforeNoop = (await prisma.user.findUniqueOrThrow({
      where: { id: target.id },
      select: { tokenVersion: true },
    })).tokenVersion;
    const noop = await update(target.id, {
      roles: ["SUPPORT"],
      status: "ACTIVE",
    });
    assert.equal(noop.status, 200, JSON.stringify(noop.body));
    assert.equal(
      (await prisma.user.findUniqueOrThrow({
        where: { id: target.id },
        select: { tokenVersion: true },
      })).tokenVersion,
      versionBeforeNoop,
    );
    assert.equal(
      (await request("/auth/me", { token: restoredSession.tokens.accessToken })).status,
      200,
    );

    const adminRoleChange = await update(
      secondEmployee.id,
      { roles: ["SUPPORT"] },
      adminToken,
    );
    assert.equal(adminRoleChange.status, 403);
    assert.equal(adminRoleChange.body.code, "OWNER_REQUIRED");
    const adminPrivilegedChange = await update(
      privilegedTarget.id,
      { status: "SUSPENDED" },
      adminToken,
    );
    assert.equal(adminPrivilegedChange.status, 403);
    assert.equal(adminPrivilegedChange.body.code, "OWNER_REQUIRED");

    const promoted = await update(target.id, { roles: ["ADMIN", "EMPLOYEE"] });
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
    assert.deepEqual(promoted.body.user.roles, ["ADMIN", "EMPLOYEE"]);
    const promotedSession = await login(target);
    assert.equal(
      (await request("/admin/users", { token: promotedSession.tokens.accessToken })).status,
      200,
    );
    const revoked = await update(target.id, { status: "REVOKED" });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    assert.equal(revoked.body.user.status, "REVOKED");
    assert.equal(
      (await request("/auth/me", { token: promotedSession.tokens.accessToken })).status,
      401,
    );
    assert.equal(
      await prisma.refreshToken.count({
        where: { userId: target.id, revokedAt: null },
      }),
      0,
    );

    const suspensionAudit = await prisma.auditLog.findFirstOrThrow({
      where: {
        tenantId: tenant.id,
        actorId: administrator.id,
        action: "admin.user.update",
        resourceId: target.id,
      },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    });
    assert.deepEqual(suspensionAudit.metadata.before, {
      roles: ["EMPLOYEE"],
      status: "ACTIVE",
    });
    assert.deepEqual(suspensionAudit.metadata.after, {
      roles: ["EMPLOYEE"],
      status: "SUSPENDED",
    });
    assert.ok(suspensionAudit.metadata.requestId);
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          action: "admin.user.update",
          resourceId: secondEmployee.id,
        },
      }),
      0,
    );

    const ownerA = await createAccount({
      email: `admin-update-owner-a-${randomUUID()}@example.test`,
      displayName: "Admin update owner A",
      roles: ["OWNER"],
      status: "ACTIVE",
    }, otherTenant.id);
    const ownerB = await createAccount({
      email: `admin-update-owner-b-${randomUUID()}@example.test`,
      displayName: "Admin update owner B",
      roles: ["OWNER"],
      status: "ACTIVE",
    }, otherTenant.id);
    const ownerAToken = (await login(ownerA, otherTenant.slug)).tokens.accessToken;
    const ownerBToken = (await login(ownerB, otherTenant.slug)).tokens.accessToken;
    const race = await Promise.all([
      update(ownerB.id, { roles: ["EMPLOYEE"] }, ownerAToken),
      update(ownerA.id, { roles: ["EMPLOYEE"] }, ownerBToken),
    ]);
    assert.deepEqual(race.map((response) => response.status).sort(), [200, 403].sort());
    const remainingOwners = await prisma.user.findMany({
      where: {
        tenantId: otherTenant.id,
        id: { in: [ownerA.id, ownerB.id] },
        status: "ACTIVE",
        roles: { has: "OWNER" },
      },
      select: { id: true },
    });
    assert.equal(remainingOwners.length, 1);
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: otherTenant.id,
          action: "admin.user.update",
          resourceId: { in: [ownerA.id, ownerB.id] },
        },
      }),
      1,
    );
  });

  await t.test("chat invitations create atomic membership without crossing tenants", async () => {
    const issue = (body, token = session.tokens.accessToken) =>
      request("/invitations", { method: "POST", token, body });
    const invitationToken = (response) => {
      const value = new URLSearchParams(
        new URL(response.body.invitation.inviteUrl).hash.slice(1),
      ).get("token");
      assert.ok(value);
      return value;
    };

    const malformed = await issue({
      email: `malformed-chat-${marker}@example.test`,
      chatId: "not-a-uuid",
    });
    assert.equal(malformed.status, 400);

    const unsupportedChats = [];
    for (const data of [
      { type: "DIRECT", scope: "INTERNAL", title: "Invitation direct target" },
      { type: "CLIENT", scope: "INTERNAL", title: "Invitation client target" },
      { type: "GROUP", scope: "EXTERNAL", title: "Invitation external target" },
    ]) {
      unsupportedChats.push(
        await prisma.chat.create({
          data: { tenantId: tenant.id, createdById: user.id, ...data },
        }),
      );
    }
    for (const target of [otherChat, ...unsupportedChats]) {
      const targetEmail = `unsupported-${target.id}@example.test`;
      const response = await issue({ email: targetEmail, chatId: target.id });
      assert.equal(response.status, 409, JSON.stringify(response.body));
      assert.equal(response.body.code, "INVITATION_TARGET_UNAVAILABLE");
      assert.equal(
        await prisma.invitation.count({
          where: { tenantId: tenant.id, email: targetEmail },
        }),
        0,
      );
    }

    const channel = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "CHANNEL",
        title: "Invitation channel target",
      },
    });
    const sharedEmail = `chat-invitation-${marker}@example.test`;
    const workspace = await issue({ email: sharedEmail });
    const firstGroup = await issue({ email: sharedEmail, chatId: chat.id });
    const channelInvitation = await issue({
      email: sharedEmail,
      chatId: channel.id,
    });
    assert.equal(workspace.status, 201);
    assert.equal(workspace.body.invitation.chatId, null);
    assert.equal(firstGroup.status, 201);
    assert.equal(firstGroup.body.invitation.chatId, chat.id);
    assert.equal(channelInvitation.status, 201);
    assert.equal(channelInvitation.body.invitation.chatId, channel.id);

    const currentGroup = await issue({ email: sharedEmail, chatId: chat.id });
    assert.equal(currentGroup.status, 201, JSON.stringify(currentGroup.body));
    const invitationStatuses = await prisma.invitation.findMany({
      where: {
        id: {
          in: [
            workspace.body.invitation.id,
            firstGroup.body.invitation.id,
            channelInvitation.body.invitation.id,
            currentGroup.body.invitation.id,
          ],
        },
      },
      select: { id: true, status: true },
    });
    assert.equal(
      invitationStatuses.find(
        (item) => item.id === workspace.body.invitation.id,
      ).status,
      "PENDING",
    );
    assert.equal(
      invitationStatuses.find(
        (item) => item.id === firstGroup.body.invitation.id,
      ).status,
      "REVOKED",
    );
    assert.equal(
      invitationStatuses.find(
        (item) => item.id === channelInvitation.body.invitation.id,
      ).status,
      "PENDING",
    );
    assert.equal(
      invitationStatuses.find(
        (item) => item.id === currentGroup.body.invitation.id,
      ).status,
      "PENDING",
    );

    const invitedPassword = `Chat-invitation-${randomUUID()}-password`;
    const acceptIp = `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`;
    const acceptBody = {
      token: invitationToken(currentGroup),
      displayName: "Integration chat invited member",
      password: invitedPassword,
      clientNonce: `chat-invitation-${randomUUID()}`,
    };
    const accepted = await request("/invitations/accept", {
      method: "POST",
      body: acceptBody,
      ip: acceptIp,
    });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
    assert.equal(accepted.body.provisioned, true);
    assert.equal(accepted.body.invitation.chatId, chat.id);
    const invitedUser = await prisma.user.findUniqueOrThrow({
      where: { tenantId_email: { tenantId: tenant.id, email: sharedEmail } },
    });
    const membershipKey = {
      tenantId: tenant.id,
      chatId: chat.id,
      userId: invitedUser.id,
    };
    const membership = await prisma.chatMember.findUniqueOrThrow({
      where: { tenantId_chatId_userId: membershipKey },
    });
    assert.equal(membership.role, "MEMBER");
    assert.equal(membership.canPost, true);
    const memberChats = await request("/chats/page?limit=100", {
      token: accepted.body.tokens.accessToken,
    });
    assert.equal(memberChats.status, 200);
    assert.ok(memberChats.body.items.some((item) => item.id === chat.id));
    assert.equal(
      memberChats.body.items.some((item) => item.id === channel.id),
      false,
    );

    const replay = await request("/invitations/accept", {
      method: "POST",
      body: acceptBody,
      ip: acceptIp,
    });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.deduplicated, true);
    assert.equal(replay.body.provisioned, true);
    assert.equal(
      await prisma.chatMember.count({ where: membershipKey }),
      1,
    );
    const acceptanceAudit = await prisma.auditLog.findMany({
      where: {
        tenantId: tenant.id,
        actorId: invitedUser.id,
        action: "invitation.accept",
        resourceId: currentGroup.body.invitation.id,
      },
    });
    assert.equal(acceptanceAudit.length, 1);
    assert.deepEqual(acceptanceAudit[0].metadata, {
      method: "local",
      chatId: chat.id,
    });
    const memberCannotIssue = await issue(
      { email: `forbidden-chat-${marker}@example.test`, chatId: channel.id },
      accepted.body.tokens.accessToken,
    );
    assert.equal(memberCannotIssue.status, 403);

    const channelAccepted = await request("/invitations/accept", {
      method: "POST",
      token: accepted.body.tokens.accessToken,
      body: {
        token: invitationToken(channelInvitation),
        mode: "existing",
        clientNonce: `channel-invitation-${randomUUID()}`,
      },
      ip: acceptIp,
    });
    assert.equal(channelAccepted.status, 200, JSON.stringify(channelAccepted.body));
    assert.equal(channelAccepted.body.provisioned, false);
    assert.equal(channelAccepted.body.invitation.chatId, channel.id);
    const channelMembership = await prisma.chatMember.findUniqueOrThrow({
      where: {
        tenantId_chatId_userId: {
          tenantId: tenant.id,
          chatId: channel.id,
          userId: invitedUser.id,
        },
      },
    });
    assert.equal(channelMembership.role, "MEMBER");
    assert.equal(channelMembership.canPost, false);
    const channelPost = await request(`/chats/${channel.id}/messages`, {
      method: "POST",
      token: accepted.body.tokens.accessToken,
      body: {
        clientMessageId: randomUUID(),
        text: `Invitation channel post ${randomUUID()}`,
      },
    });
    assert.equal(channelPost.status, 403, JSON.stringify(channelPost.body));
    assert.equal(channelPost.body.code, "POSTING_DISABLED");

    const existingPassword = `Existing-chat-${randomUUID()}-password`;
    const existingUser = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `existing-chat-${marker}@example.test`,
        displayName: "Integration existing chat member",
        passwordHash: await argon2.hash(existingPassword),
        roles: ["EMPLOYEE"],
        status: "ACTIVE",
      },
    });
    const existingMembership = await prisma.chatMember.create({
      data: {
        tenantId: tenant.id,
        chatId: channel.id,
        userId: existingUser.id,
        role: "ADMIN",
      },
    });
    const existingLogin = await request("/auth/login", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        organizationSlug: tenant.slug,
        email: existingUser.email,
        password: existingPassword,
      },
    });
    assert.equal(existingLogin.status, 200);
    const existingInvitation = await issue({
      email: existingUser.email,
      chatId: channel.id,
    });
    assert.equal(existingInvitation.status, 201);
    const existingAcceptBody = {
      token: invitationToken(existingInvitation),
      mode: "existing",
      clientNonce: `existing-chat-${randomUUID()}`,
    };
    const existingAccepted = await request("/invitations/accept", {
      method: "POST",
      token: existingLogin.body.tokens.accessToken,
      body: existingAcceptBody,
      ip: acceptIp,
    });
    assert.equal(existingAccepted.status, 200, JSON.stringify(existingAccepted.body));
    assert.equal(existingAccepted.body.provisioned, false);
    assert.equal(existingAccepted.body.invitation.chatId, channel.id);
    const unchangedUser = await prisma.user.findUniqueOrThrow({
      where: { id: existingUser.id },
    });
    assert.equal(unchangedUser.displayName, existingUser.displayName);
    assert.equal(unchangedUser.passwordHash, existingUser.passwordHash);
    assert.deepEqual(unchangedUser.roles, existingUser.roles);
    const preservedMembership = await prisma.chatMember.findUniqueOrThrow({
      where: {
        tenantId_chatId_userId: {
          tenantId: tenant.id,
          chatId: channel.id,
          userId: existingUser.id,
        },
      },
    });
    assert.equal(preservedMembership.role, "ADMIN");
    assert.equal(preservedMembership.canPost, true);
    assert.equal(
      preservedMembership.joinedAt.toISOString(),
      existingMembership.joinedAt.toISOString(),
    );

    const existingReplay = await request("/invitations/accept", {
      method: "POST",
      token: existingLogin.body.tokens.accessToken,
      body: existingAcceptBody,
      ip: acceptIp,
    });
    assert.equal(existingReplay.status, 200);
    assert.equal(existingReplay.body.deduplicated, true);
    assert.equal(
      await prisma.chatMember.count({
        where: {
          tenantId: tenant.id,
          chatId: channel.id,
          userId: existingUser.id,
        },
      }),
      1,
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: existingUser.id,
          action: "invitation.accept",
          resourceId: existingInvitation.body.invitation.id,
        },
      }),
      1,
    );

    const unavailableTarget = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: "Invitation target changed before acceptance",
      },
    });
    const unavailableEmail = `changed-target-${marker}@example.test`;
    const unavailableInvitation = await issue({
      email: unavailableEmail,
      chatId: unavailableTarget.id,
    });
    assert.equal(unavailableInvitation.status, 201);
    await prisma.chat.update({
      where: { id: unavailableTarget.id },
      data: { type: "DIRECT" },
    });
    const unavailableAccept = await request("/invitations/accept", {
      method: "POST",
      ip: `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`,
      body: {
        token: invitationToken(unavailableInvitation),
        displayName: "Unavailable chat target",
        password: `Unavailable-${randomUUID()}-password`,
        clientNonce: `unavailable-chat-${randomUUID()}`,
      },
    });
    assert.equal(unavailableAccept.status, 410);
    assert.equal(unavailableAccept.body.code, "INVITATION_TARGET_UNAVAILABLE");
    assert.equal(
      await prisma.user.count({
        where: { tenantId: tenant.id, email: unavailableEmail },
      }),
      0,
    );
    assert.equal(
      await prisma.chatMember.count({
        where: { tenantId: tenant.id, chatId: unavailableTarget.id },
      }),
      0,
    );
    assert.equal(
      (
        await prisma.invitation.findUniqueOrThrow({
          where: { id: unavailableInvitation.body.invitation.id },
        })
      ).status,
      "PENDING",
    );
  });

  await t.test("PostgreSQL rejects cross-tenant relations", async () => {
    const expectForeignKeyViolation = (operation) =>
      assert.rejects(operation, { code: "P2003" });

    await expectForeignKeyViolation(
      prisma.chat.create({
        data: {
          tenantId: tenant.id,
          createdById: otherUser.id,
          type: "GROUP",
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.chatMember.create({
        data: {
          tenantId: tenant.id,
          chatId: otherChat.id,
          userId: user.id,
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.message.create({
        data: {
          tenantId: tenant.id,
          chatId: chat.id,
          senderId: otherUser.id,
          text: "Cross-tenant sender",
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.message.create({
        data: {
          tenantId: tenant.id,
          chatId: chat.id,
          senderId: user.id,
          replyToMessageId: otherMessage.id,
          text: "Cross-tenant reply",
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.message.create({
        data: {
          tenantId: tenant.id,
          chatId: chat.id,
          senderId: user.id,
          forwardedFromMessageId: otherMessage.id,
          text: "Cross-tenant forward",
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.conversationPin.create({
        data: {
          tenantId: tenant.id,
          chatId: chat.id,
          messageId: otherMessage.id,
          pinnedById: user.id,
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.messageRead.create({
        data: {
          tenantId: tenant.id,
          chatId: chat.id,
          messageId: otherMessage.id,
          userId: user.id,
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.messageReaction.create({
        data: {
          tenantId: tenant.id,
          messageId: otherMessage.id,
          userId: user.id,
          emoji: "👍",
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.messageReport.create({
        data: {
          id: `report_${randomUUID()}`,
          tenantId: tenant.id,
          conversationId: otherChat.id,
          messageId: otherMessage.id,
          reporterId: user.id,
          reason: "spam",
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.operationRequest.create({
        data: {
          tenantId: tenant.id,
          actorId: otherUser.id,
          scope: "integration.reaction",
          clientNonce: `cross-tenant-${marker}`,
          requestHash: randomUUID().replaceAll("-", "").padEnd(64, "0"),
          entityId: otherMessage.id,
          expiresAt: new Date(Date.now() + 60_000),
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.refreshToken.create({
        data: {
          tenantId: tenant.id,
          userId: otherUser.id,
          familyId: randomUUID(),
          tokenHash: randomUUID().replaceAll("-", "").padEnd(64, "0"),
          expiresAt: new Date(Date.now() + 60_000),
          familyExpiresAt: new Date(Date.now() + 60_000),
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.authRequest.create({
        data: {
          scope: "integration.cross-tenant",
          nonceHash: randomUUID().replaceAll("-", "").padEnd(64, "0"),
          requestHash: randomUUID().replaceAll("-", "").padEnd(64, "0"),
          tenantId: tenant.id,
          resultUserId: otherUser.id,
          expiresAt: new Date(Date.now() + 60_000),
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.invitation.create({
        data: {
          tenantId: tenant.id,
          email: `cross-tenant-${marker}@example.test`,
          tokenHash: randomUUID().replaceAll("-", "").padEnd(64, "0"),
          invitedById: otherUser.id,
          expiresAt: new Date(Date.now() + 60_000),
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.invitation.create({
        data: {
          tenantId: tenant.id,
          chatId: otherChat.id,
          email: `cross-tenant-chat-${marker}@example.test`,
          tokenHash: randomUUID().replaceAll("-", "").padEnd(64, "0"),
          invitedById: user.id,
          expiresAt: new Date(Date.now() + 60_000),
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.emailVerification.create({
        data: {
          challengeHash: randomUUID().replaceAll("-", "").padEnd(64, "0"),
          tenantId: tenant.id,
          userId: otherUser.id,
          passwordHash: user.passwordHash,
          codeHash: randomUUID().replaceAll("-", "").padEnd(64, "0"),
          expiresAt: new Date(Date.now() + 60_000),
        },
      }),
    );
    await expectForeignKeyViolation(
      prisma.auditLog.create({
        data: {
          tenantId: tenant.id,
          actorId: otherUser.id,
          action: "integration.cross-tenant",
          resourceType: "integration",
        },
      }),
    );
  });

  await t.test("read marker never moves backwards", async () => {
    const peer = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `peer-${marker}@example.test`,
        displayName: "Integration test peer",
        passwordHash: user.passwordHash,
        status: "ACTIVE",
      },
    });
    await prisma.chatMember.create({
      data: {
        tenantId: tenant.id,
        chatId: chat.id,
        userId: peer.id,
        role: "MEMBER",
      },
    });
    const now = Date.now();
    const older = await prisma.message.create({
      data: {
        tenantId: tenant.id,
        chatId: chat.id,
        senderId: peer.id,
        text: "Older message",
        createdAt: new Date(now - 2_000),
      },
    });
    const newer = await prisma.message.create({
      data: {
        tenantId: tenant.id,
        chatId: chat.id,
        senderId: peer.id,
        text: "Newer message",
        createdAt: new Date(now - 1_000),
      },
    });
    await prisma.chat.update({
      where: { id: chat.id },
      data: { updatedAt: newer.createdAt },
    });

    const readNewer = await request(`/chats/${chat.id}/read`, {
      method: "POST",
      token: session.tokens.accessToken,
      body: { messageId: newer.id },
    });
    assert.equal(readNewer.status, 204);
    const readOlder = await request(`/chats/${chat.id}/read`, {
      method: "POST",
      token: session.tokens.accessToken,
      body: { messageId: older.id },
    });
    assert.equal(readOlder.status, 204);

    const membership = await prisma.chatMember.findUniqueOrThrow({
      where: {
        tenantId_chatId_userId: {
          tenantId: tenant.id,
          chatId: chat.id,
          userId: user.id,
        },
      },
    });
    assert.equal(
      membership.lastReadAt.toISOString(),
      newer.createdAt.toISOString(),
    );

    const response = await request("/chats/page?limit=10", {
      token: session.tokens.accessToken,
    });
    assert.equal(response.status, 200);
    const found = response.body.items.find((item) => item.id === chat.id);
    assert.equal(found.unreadCount, 0);
  });

  await t.test("message replies preserve quotes, access and idempotency", async () => {
    const send = (chatId, body) =>
      request(`/chats/${chatId}/messages`, {
        method: "POST",
        token: session.tokens.accessToken,
        body,
      });
    const targetText = `Reply target ${randomUUID()} — ✅`;
    const target = await send(chat.id, {
      clientMessageId: randomUUID(),
      text: targetText,
    });
    assert.equal(target.status, 201, JSON.stringify(target.body));

    const input = {
      clientMessageId: randomUUID(),
      text: `Reply ${randomUUID()} — 📨`,
      replyToMessageId: target.body.id,
    };
    const reply = await send(chat.id, input);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    assert.equal(reply.body.replyToMessageId, target.body.id);
    assert.deepEqual(reply.body.replyTo, {
      id: target.body.id,
      senderId: user.id,
      kind: "TEXT",
      text: targetText,
      deletedAt: null,
    });

    const replay = await send(chat.id, input);
    assert.equal(replay.status, 201, JSON.stringify(replay.body));
    assert.equal(replay.body.id, reply.body.id);
    assert.deepEqual(replay.body.replyTo, reply.body.replyTo);

    const page = await request(`/chats/${chat.id}/messages?limit=10`, {
      token: session.tokens.accessToken,
    });
    assert.equal(page.status, 200);
    assert.deepEqual(
      page.body.items.find((item) => item.id === reply.body.id).replyTo,
      reply.body.replyTo,
    );

    const otherChat = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Reply isolation ${randomUUID()}`,
        members: { create: { userId: user.id, role: "OWNER" } },
      },
    });
    const outsideTarget = await send(otherChat.id, {
      clientMessageId: randomUUID(),
      text: "Outside reply target",
    });
    const outsideReply = await send(chat.id, {
      clientMessageId: randomUUID(),
      text: "Outside reply must fail",
      replyToMessageId: outsideTarget.body.id,
    });
    assert.equal(outsideReply.status, 400);

    await prisma.message.update({
      where: { id: target.body.id },
      data: { deletedAt: new Date() },
    });
    const deletedReply = await send(chat.id, {
      clientMessageId: randomUUID(),
      text: "Deleted reply must fail",
      replyToMessageId: target.body.id,
    });
    assert.equal(deletedReply.status, 400);
  });

  await t.test("message forwarding preserves source access and idempotency", async () => {
    const send = (chatId, body, token = session.tokens.accessToken) =>
      request(`/chats/${chatId}/messages`, { method: "POST", token, body });
    const destination = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Forwarding destination ${randomUUID()}`,
        members: { create: { userId: user.id, role: "OWNER" } },
      },
    });
    const sourceText = `Forwarding source ${randomUUID()}`;
    const source = await send(chat.id, {
      clientMessageId: randomUUID(),
      text: `  ${sourceText}  `,
    });
    assert.equal(source.status, 201, JSON.stringify(source.body));
    assert.equal(source.body.forwardedFromMessageId, null);

    const inheritedBody = {
      clientMessageId: randomUUID(),
      forwardedFromMessageId: source.body.id,
    };
    const inherited = await send(destination.id, inheritedBody);
    assert.equal(inherited.status, 201, JSON.stringify(inherited.body));
    assert.equal(inherited.body.chatId, destination.id);
    assert.equal(inherited.body.kind, "TEXT");
    assert.equal(inherited.body.text, sourceText);
    assert.equal(inherited.body.forwardedFromMessageId, source.body.id);
    assert.deepEqual(inherited.body.metadata, {});

    const replay = await send(destination.id, inheritedBody);
    assert.equal(replay.status, 201, JSON.stringify(replay.body));
    assert.equal(replay.body.id, inherited.body.id);
    const alternateSource = await prisma.message.create({
      data: {
        tenantId: tenant.id,
        chatId: chat.id,
        senderId: user.id,
        text: `Alternate forwarding source ${randomUUID()}`,
      },
    });
    const conflict = await send(destination.id, {
      ...inheritedBody,
      forwardedFromMessageId: alternateSource.id,
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, "IDEMPOTENCY_CONFLICT");

    const explicit = await send(destination.id, {
      clientMessageId: randomUUID(),
      forwardedFromMessageId: source.body.id,
      text: `  Explicit forwarding text ${randomUUID()}  `,
      metadata: { origin: "explicit" },
    });
    assert.equal(explicit.status, 201, JSON.stringify(explicit.body));
    assert.match(explicit.body.text, /^Explicit forwarding text /);
    assert.deepEqual(explicit.body.metadata, { origin: "explicit" });

    const history = await request(`/chats/${destination.id}/messages?limit=10`, {
      token: session.tokens.accessToken,
    });
    assert.equal(history.status, 200);
    assert.equal(history.body.items.length, 2);
    assert.ok(
      history.body.items.every(
        (message) => message.forwardedFromMessageId === source.body.id,
      ),
    );
    assert.equal(
      await prisma.auditLog.count({
        where: {
          tenantId: tenant.id,
          actorId: user.id,
          action: "chat.message.send",
          metadata: {
            path: ["forwardedFromMessageId"],
            equals: source.body.id,
          },
        },
      }),
      2,
    );

    for (const sourceId of [randomUUID(), otherMessage.id]) {
      const response = await send(destination.id, {
        clientMessageId: randomUUID(),
        forwardedFromMessageId: sourceId,
      });
      assert.equal(response.status, 404, JSON.stringify(response.body));
      assert.equal(response.body.code, "FORWARD_SOURCE_NOT_FOUND");
    }
    const nonMemberChat = await prisma.chat.create({
      data: {
        tenantId: tenant.id,
        createdById: user.id,
        type: "GROUP",
        title: `Forwarding non-member ${randomUUID()}`,
      },
    });
    const nonMemberSource = await prisma.message.create({
      data: {
        tenantId: tenant.id,
        chatId: nonMemberChat.id,
        senderId: user.id,
        text: "Unavailable forwarding source",
      },
    });
    const forbidden = await send(destination.id, {
      clientMessageId: randomUUID(),
      forwardedFromMessageId: nonMemberSource.id,
    });
    assert.equal(forbidden.status, 403);

    const deletedSource = await prisma.message.create({
      data: {
        tenantId: tenant.id,
        chatId: chat.id,
        senderId: user.id,
        text: "Deleted forwarding source",
        deletedAt: new Date(),
      },
    });
    const deleted = await send(destination.id, {
      clientMessageId: randomUUID(),
      forwardedFromMessageId: deletedSource.id,
    });
    assert.equal(deleted.status, 404);
    assert.equal(deleted.body.code, "FORWARD_SOURCE_NOT_FOUND");
    const malformed = await send(destination.id, {
      clientMessageId: randomUUID(),
      forwardedFromMessageId: "not-a-uuid",
    });
    assert.equal(malformed.status, 400);
    const anonymous = await send(destination.id, inheritedBody, null);
    assert.equal(anonymous.status, 401);

    await prisma.message.delete({ where: { id: source.body.id } });
    assert.equal(
      await prisma.message.count({
        where: {
          tenantId: tenant.id,
          chatId: destination.id,
          forwardedFromMessageId: source.body.id,
        },
      }),
      0,
    );
    const detached = await prisma.message.findMany({
      where: { tenantId: tenant.id, chatId: destination.id },
    });
    assert.equal(detached.length, 2);
    assert.ok(detached.every((message) => message.forwardedFromMessageId === null));
  });

  await t.test("message idempotency checks the payload hash", async () => {
    const clientMessageId = randomUUID();
    const first = await request(`/chats/${chat.id}/messages`, {
      method: "POST",
      token: session.tokens.accessToken,
      body: {
        clientMessageId,
        text: "  Idempotent message  ",
        metadata: { b: 2, a: { z: 1, y: [3, 2] } },
      },
    });
    assert.equal(first.status, 201);

    const stored = await prisma.message.findUniqueOrThrow({
      where: {
        tenantId_chatId_clientMessageId: {
          tenantId: tenant.id,
          chatId: chat.id,
          clientMessageId,
        },
      },
    });
    assert.match(stored.clientMessageHash, /^[a-f0-9]{64}$/);

    const repeated = await request(`/chats/${chat.id}/messages`, {
      method: "POST",
      token: session.tokens.accessToken,
      body: {
        clientMessageId,
        kind: "TEXT",
        text: "Idempotent message",
        metadata: { a: { y: [3, 2], z: 1 }, b: 2 },
      },
    });
    assert.equal(repeated.status, 201);
    assert.equal(repeated.body.id, first.body.id);

    const conflict = await request(`/chats/${chat.id}/messages`, {
      method: "POST",
      token: session.tokens.accessToken,
      body: {
        clientMessageId,
        text: "Idempotent message",
        metadata: { a: { y: [2, 3], z: 1 }, b: 2 },
      },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, "IDEMPOTENCY_CONFLICT");

    const messageCount = await prisma.message.count({
      where: { tenantId: tenant.id, chatId: chat.id, clientMessageId },
    });
    assert.equal(messageCount, 1);
    const outboxCount = await prisma.outboxEvent.count({
      where: {
        tenantId: tenant.id,
        aggregateType: "message",
        aggregateId: first.body.id,
      },
    });
    assert.equal(outboxCount, 1);

    const list = await request(`/chats/${chat.id}/messages?limit=100`, {
      token: session.tokens.accessToken,
    });
    assert.equal(list.status, 200);
    assert.equal(
      list.body.items.filter(
        (message) => message.clientMessageId === clientMessageId,
      ).length,
      1,
    );
  });

  await t.test("tenant limits persist in Redis", async () => {
    const response = await request("/tenant/limits", {
      method: "PUT",
      token: session.tokens.accessToken,
      body: { messageMaxCharacters: 4096 },
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.messageMaxCharacters, 4096);

    const stored = await redis.get(`dchat:tenant-limits:${tenant.id}`);
    assert.equal(JSON.parse(stored).messageMaxCharacters, 4096);
  });

  await t.test("current user rejects revoked access tokens", async () => {
    const revoked = await request("/auth/sessions/revoke-all", {
      method: "POST",
      token: session.tokens.accessToken,
    });
    assert.equal(revoked.status, 204);

    for (const path of ["/auth/me", "/profile"]) {
      const response = await request(path, {
        token: session.tokens.accessToken,
      });
      assert.equal(response.status, 401, path);
    }
  });

  await t.test("suspended user and tenant cannot continue or renew a session", async () => {
    for (const [model, id] of [[prisma.user, user.id], [prisma.tenant, tenant.id]]) {
      const login = await request("/auth/login", {
        method: "POST", body: { organizationSlug: tenant.slug, email, password },
      });
      assert.equal(login.status, 200);
      const { accessToken, refreshToken } = login.body.tokens;
      await model.update({ where: { id }, data: { status: "SUSPENDED" } });
      try {
        assert.equal((await request("/profile", {token:accessToken})).status,401);
        assert.equal((await request("/profile", {token:accessToken, method:"PATCH", body:{bio:"reject"}})).status,401);
        assert.equal((await request("/auth/me", { token: accessToken })).status, 401);
        assert.equal((await request("/auth/refresh", {
          method: "POST", body: { refreshToken },
        })).status, 401);
      } finally {
        await model.update({ where: { id }, data: { status: "ACTIVE" } });
      }
    }
  });

  await t.test("rotated refresh reuse revokes the replacement family", async () => {
    const login = await request("/auth/login", {
      method: "POST", body: { organizationSlug: tenant.slug, email, password },
    });
    assert.equal(login.status, 200);
    const rotate = (refreshToken) => request("/auth/refresh", { method: "POST", body: { refreshToken } });
    const first = login.body.tokens.refreshToken;
    const rotated = await rotate(first);
    assert.equal(rotated.status, 200);
    assert.equal((await rotate(first)).status, 401);
    assert.equal((await request("/auth/me", { token: rotated.body.tokens.accessToken })).status, 401);
    assert.equal((await rotate(rotated.body.tokens.refreshToken)).status, 401);
  });

  await t.test("logout and refresh reuse enforce session revocation", async () => {
    const ip = `198.51.${parseInt(marker.slice(0, 2), 16)}.${testAddress++}`;
    const secondLogin = await request("/auth/login", {
      method: "POST",
      ip,
      body: {
        organizationSlug: tenant.slug,
        email,
        password,
        deviceName: "Second Docker integration session",
      },
    });
    assert.equal(secondLogin.status, 200);

    const loggedOut = await request("/auth/logout", {
      method: "POST",
      token: secondLogin.body.tokens.accessToken,
      body: { refreshToken: secondLogin.body.tokens.refreshToken },
    });
    assert.equal(loggedOut.status, 204);
    assert.equal((await request("/auth/me", {
      token: secondLogin.body.tokens.accessToken,
    })).status, 401);

    const activeLogin = await request("/auth/login", {
      method: "POST",
      ip,
      body: {
        organizationSlug: tenant.slug,
        email,
        password,
        deviceName: "Active Docker integration session",
      },
    });
    assert.equal(activeLogin.status, 200);
    const activeSession = await request("/auth/me", {
      token: activeLogin.body.tokens.accessToken,
    });
    assert.equal(activeSession.status, 200);

    const refreshed = await request("/auth/refresh", {
      method: "POST",
      body: { refreshToken: secondLogin.body.tokens.refreshToken },
    });
    assert.equal(refreshed.status, 401);

    const afterReplay = await request("/auth/me", {
      token: activeLogin.body.tokens.accessToken,
    });
    assert.equal(afterReplay.status, 401);
  });
});
