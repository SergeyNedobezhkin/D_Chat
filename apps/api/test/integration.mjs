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
const password = `Integration-${randomUUID()}-password`;
const email = `integration-${marker}@example.test`;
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
  const passwordHash = await argon2.hash(password);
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
      passwordHash,
      roles: ["OWNER"],
      status: "ACTIVE",
    },
  });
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
      passwordHash,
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
});

after(async () => {
  for (const currentTenant of [tenant, otherTenant]) {
    if (!currentTenant) continue;
    await redis.del(`dchat:tenant-limits:${currentTenant.id}`);
    await prisma.$transaction(async (transaction) => {
      await transaction.emailVerification.deleteMany({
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
      await transaction.message.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.outboxEvent.deleteMany({
        where: { tenantId: currentTenant.id },
      });
      await transaction.auditLog.deleteMany({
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
  const ip = `198.51.100.${testAddress++}`;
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
    const ip = `198.51.100.${testAddress++}`;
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
      ip: `198.51.100.${testAddress++}`,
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
    assert.deepEqual(audit.metadata, { changedFields: ["displayName"] });

    const unaffectedUser = await prisma.user.findUniqueOrThrow({
      where: { id: otherUser.id },
    });
    assert.equal(unaffectedUser.displayName, otherUser.displayName);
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

  await t.test("logout and refresh reuse enforce session revocation", async () => {
    const secondLogin = await request("/auth/login", {
      method: "POST",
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

    const activeLogin = await request("/auth/login", {
      method: "POST",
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
