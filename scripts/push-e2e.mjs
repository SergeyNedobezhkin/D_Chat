import assert from "node:assert/strict";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";

async function until(read) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await delay(150);
  }
  assert.fail("Web Push state did not settle");
}

async function prepareSender(db, page, email, password) {
  const organizationSlug = process.env.DCHAT_NEST_ORGANIZATION_SLUG;
  const tenant = await db.tenant.findUniqueOrThrow({
    where: { slug: organizationSlug },
  });
  const tenantId = tenant.id;
  const owner = await db.user.findFirstOrThrow({ where: { tenantId, email } });
  const login = randomUUID() + "@example.test";
  await db.user.create({
    data: {
      tenantId,
      email: login,
      passwordHash: await argon2.hash(password),
      displayName: "Push sender",
      roles: ["EMPLOYEE"],
      status: "ACTIVE",
    },
  });
  const base = "http://127.0.0.1:13301/api/v1";
  const http = page.context().request;
  const auth = await http.post(base + "/auth/login", {
    data: { email: login, password, organizationSlug },
  });
  assert.equal(auth.status(), 200);
  const headers = {
    authorization: "Bearer " + (await auth.json()).tokens.accessToken,
  };
  const created = await http.post(base + "/chats", {
    headers,
    data: {
      type: "GROUP",
      title: "Уведомления " + randomUUID(),
      memberIds: [owner.id],
      clientNonce: randomUUID(),
    },
  });
  assert.equal(created.status(), 201);
  const chat = (await created.json()).chat;
  return async () => {
    const text = "Push " + randomUUID();
    const res = await http.post(base + "/chats/" + chat.id + "/messages", {
      headers,
      data: { text, clientMessageId: randomUUID() },
    });
    assert.equal(res.status(), 201);
    return { id: (await res.json()).id, text, chatId: chat.id };
  };
}

export async function pushPreview(browser, email, password) {
  assert.equal(
    process.env.DCHAT_AUTH_SECRET,
    "integration-only-secret-for-disposable-services",
  );
  const db = new PrismaClient();
  try {
    for (const nest of [true, false]) {
      const origin = "http://localhost:" + (nest ? 13300 : 13310);
      const path =
        (nest ? "/api/nest" : "/api") + "/notifications/subscriptions";
      const desktop = { width: 1400, height: 940 };
      const page = await browser.newPage({ viewport: desktop });
      page.setDefaultTimeout(30000);
      const keys = {
        p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
        auth: randomBytes(16).toString("base64url"),
      };
      await page.addInitScript((keys) => {
        let permission = "default",
          sub = null;
        window.pushTest = {
          prompts: 0,
          kind: "retry",
          set(value) {
            permission = value;
          },
        };
        Object.defineProperty(Notification, "permission", {
          get: () => permission,
        });
        Notification.requestPermission = async () => {
          if (!navigator.userActivation.isActive) throw Error("not activated");
          window.pushTest.prompts++;
          return (permission = "granted");
        };
        PushManager.prototype.getSubscription = async () => sub;
        PushManager.prototype.subscribe = async () => {
          const endpoint =
            "https://push.example.org/" +
            window.pushTest.kind +
            "/" +
            crypto.randomUUID();
          return (sub = {
            endpoint,
            toJSON: () => ({ endpoint, expirationTime: null, keys }),
            unsubscribe: async () => {
              sub = null;
              return true;
            },
          });
        };
      }, keys);
      // Exercise the real preview BFF. Simulate only the Edge subscription service
      // so its production sender never sees a browser fixture.
      let configured = false,
        fail = false,
        conflict = true;
      let edgeMapping = false;
      await page.route("**" + path, async (route) => {
        const method = route.request().method();
        if (method === "GET" && fail) {
          fail = false;
          return route.fulfill({ status: 503, json: {} });
        }
        if (method === "GET" && !configured)
          return route.fulfill({
            json: {
              webPush: { configured: false, publicKey: null },
              subscriptions: [],
            },
          });
        if (method === "POST" && conflict) {
          conflict = false;
          return route.fulfill({
            status: 409,
            json: { code: "PUSH_SUBSCRIPTION_ALREADY_REGISTERED" },
          });
        }
        if (nest) return route.continue();
        if (method !== "GET") edgeMapping = method === "POST";
        return route.fulfill({
          status: method === "POST" ? 201 : 200,
          json: {
            webPush: { configured: true, publicKey: keys.p256dh },
            subscriptions: [],
          },
        });
      });
      const calls = [];
      page.on("request", (r) => {
        if (r.url() === origin + path) calls.push(r.method());
      });
      await page.goto(origin);
      await page.locator('input[type="email"]').fill(email);
      await page.locator('input[type="password"]').fill(password);
      await page.locator('input[type="password"]').press("Enter");
      const modal = page.locator(".settings-dialog");
      const open = async () => {
        await page
          .locator("nav button:visible")
          .filter({ hasText: /^Профиль$/ })
          .first()
          .click();

        await modal
          .getByRole("button", { name: "Раздел настроек: Уведомления" })
          .click();
        await modal.locator(".notification-device-action").waitFor();
      };
      const action = modal.locator(".notification-device-action");
      const close = async () => {
        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "hidden" });
      };
      const posted = () =>
        page.waitForResponse(
          (r) =>
            r.url() === origin + path &&
            r.request().method() === "POST" &&
            r.ok(),
        );
      const enable = async () => {
        const ready = posted();
        await action.focus();
        await action.press("Enter");
        await ready;
        await modal.getByText("Убрать устройство", { exact: true }).waitFor();
      };
      await open();
      assert.ok(await action.isDisabled());
      assert.equal(await page.evaluate(() => window.pushTest.prompts), 0);
      await close();
      configured = true;
      await page.evaluate(() => window.pushTest.set("denied"));
      await open();
      await modal
        .getByText(/заблокированы в настройках браузера/)
        .first()
        .waitFor();
      assert.ok(await action.isDisabled());
      await close();
      await page.evaluate(() => window.pushTest.set("default"));
      fail = true;
      await open();
      await modal
        .getByRole("button", { name: "Повторить", exact: true })
        .click();
      await modal.getByText("Включить", { exact: true }).first().waitFor();
      assert.equal(await page.evaluate(() => window.pushTest.prompts), 0);
      await page.setViewportSize({ width: 390, height: 844 });
      await enable();
      assert.equal(calls.filter((x) => x === "POST").length, 2);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      for (const type of ["online", "dchat:pwa-push-subscription-changed"]) {
        const ready = posted();
        await page.evaluate(
          (type) => window.dispatchEvent(new Event(type)),
          type,
        );
        await ready;
      }
      assert.equal(await page.evaluate(() => window.pushTest.prompts), 1);
      console.log(
        (nest ? "NestJS" : "Edge") +
          " push configuration, denied, retry, keyboard, conflict and mobile resync OK",
      );
      await page.setViewportSize(desktop);
      let delivered;
      if (nest) {
        const headers = { origin, "x-dchat-bff": "1" };
        const prefs = async (enabled) => {
          const response = await page
            .context()
            .request.patch(origin + "/api/nest/notifications/preferences", {
              headers,
              data: { pushEnabled: true, messageNotifications: enabled },
            });
          assert.ok(response.ok());
        };
        const send = await prepareSender(db, page, email, password);
        await prefs(false);
        const muted = await send();
        const job = (id, status) =>
          until(() =>
            db.pushDelivery.findFirst({ where: { messageId: id, status } }),
          );
        await job(muted.id, "SKIPPED");
        await prefs(true);
        delivered = await send();
        assert.equal((await job(delivered.id, "SENT")).attempts, 2);
        console.log(
          "NestJS encrypted message to mock, preferences and provider retry OK",
        );
      }
      await action.click();
      await modal.getByText("Включить", { exact: true }).first().waitFor();
      if (nest) {
        await page.evaluate(() => {
          window.pushTest.kind = "expire";
        });
        await enable();
        const send = await prepareSender(db, page, email, password);
        await send();
        await until(async () => (await db.pushSubscription.count()) === 0);
        await action.click();
        await modal.getByText("Включить", { exact: true }).first().waitFor();
        await page.goto(
          origin + "/?source=notification&conversation=" + delivered.chatId,
        );
        await page
          .locator(".message-stack")
          .getByText(delivered.text, { exact: true })
          .waitFor();
        assert.ok(!page.url().includes("conversation="));
        await page.goto(
          origin + "/?source=notification&conversation=" + randomUUID(),
        );
        await page.locator(".conversation-row").first().waitFor();
        assert.equal(
          await page
            .locator(".message-stack")
            .getByText(delivered.text, { exact: true })
            .count(),
          0,
        );
        await open();
        console.log(
          "NestJS push expiry and authorized or missing chat deep link OK",
        );
      }
      await enable();
      await close();
      await page
        .getByRole("button", { name: "Открыть меню профиля", exact: true })
        .click();
      const revoked = page.waitForResponse(
        (r) => r.url().endsWith("/auth/logout") && r.ok(),
      );
      await page.locator(".profile-signout").click();
      await revoked;
      assert.equal(calls.at(-1), "DELETE");
      if (nest) assert.equal(await db.pushSubscription.count(), 0);
      else assert.equal(edgeMapping, false);
      console.log(
        (nest ? "NestJS" : "Edge") + " push unsubscribe and logout detach OK",
      );
      await page.close();
    }
  } finally {
    await db.$disconnect();
  }
}
