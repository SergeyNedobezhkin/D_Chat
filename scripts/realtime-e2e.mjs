import assert from "node:assert/strict";
import { randomUUID as uuid } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";

export async function realtimePreview(browser) {
  assert.equal(
    process.env.DCHAT_AUTH_SECRET,
    "integration-only-secret-for-disposable-services",
  );
  const db = new PrismaClient();
  const origin = "http://localhost:13300",
    base = "http://127.0.0.1:13301/api/v1",
    slug = process.env.DCHAT_NEST_ORGANIZATION_SLUG;
  const a = await browser.newContext(),
    b = await browser.newContext();
  const password = uuid(),
    title = "Sync " + uuid().slice(0, 8);
  const errors = [],
    frames = [],
    tickets = new Set();
  try {
    const tenant = await db.tenant.findUniqueOrThrow({ where: { slug } });
    const tenantId = tenant.id,
      passwordHash = await argon2.hash(password);
    const user = () =>
      db.user.create({
        data: {
          email: uuid() + "@example.test",
          tenantId,
          passwordHash,
          displayName: "Realtime " + uuid().slice(0, 5),
          roles: ["EMPLOYEE"],
          status: "ACTIVE",
        },
      });
    const sender = await user(),
      reader = await user();
    const login = async () => {
      const r = await a.request.post(base + "/auth/login", {
        data: { email: sender.email, password, organizationSlug: slug },
      });
      assert.equal(r.status(), 200);
      return { authorization: "Bearer " + (await r.json()).tokens.accessToken };
    };
    let headers = await login();
    const response = await a.request.post(base + "/chats", {
      headers,
      data: {
        title,
        clientNonce: uuid(),
        type: "GROUP",
        memberIds: [reader.id],
      },
    });
    assert.equal(response.status(), 201);
    const chatId = (await response.json()).chat.id;
    const send = async (text) => {
      const data = { text, clientMessageId: uuid() };
      const post = () =>
        a.request.post(base + "/chats/" + chatId + "/messages", {
          data,
          headers,
        });
      let r = await post();
      if (r.status() === 401) {
        headers = await login();
        r = await post();
      }
      assert.equal(r.status(), 201);
      return (await r.json()).id;
    };
    const live = (p) =>
      p.locator('[data-realtime="live"]').waitFor({ state: "attached" });
    const row = (p) =>
      p.locator(".conversation-row").filter({ hasText: title });
    const msg = (p, text) =>
      p.locator(".message-stack").getByText(text, { exact: true });
    const page = async (context, actor, mobile = false) => {
      const p = await context.newPage();
      p.setDefaultTimeout(25000);
      if (mobile) await p.setViewportSize({ width: 390, height: 844 });

      p.on("pageerror", () => errors.push("page"));
      p.on("websocket", (s) => {
        if (
          !s.url().startsWith("ws://127.0.0.1:13301/socket.io/") ||
          /ticket|token/i.test(s.url())
        )
          errors.push("url");
        s.on("framesent", ({ payload }) => {
          if (/message:send|message:read|eyJ[\w-]+\./.test(payload))
            errors.push("client mutation or JWT");
          const ticket = String(payload).match(/"ticket":"([\w-]{43})"/)?.[1];
          if (ticket) {
            if (tickets.has(ticket)) errors.push("reuse");
            tickets.add(ticket);
          }
        });
        s.on("framereceived", ({ payload }) => {
          if (String(payload).includes("message:created")) frames.push(p);
        });
      });
      const doc = await p.goto(origin);
      assert.match(
        doc.headers()["content-security-policy"],
        /ws:\/\/127\.0\.0\.1:13301\/socket\.io\//,
      );
      if (actor) {
        await p.locator("input[type=email]").fill(actor.email);
        await p.locator("input[type=password]").fill(password);
        await p.locator("input[type=password]").press("Enter");
      }
      await row(p).click();
      await live(p);
      return p;
    };
    const left = await page(a, sender),
      right = await page(b, reader, true),
      tab = await page(b);
    const other = await db.tenant.create({
      data: { name: "Other", slug: uuid() },
    });
    try {
      const outsider = await db.user.create({
        data: {
          tenantId: other.id,
          email: uuid() + "@example.test",
          displayName: "Other",
          roles: ["EMPLOYEE"],
          status: "ACTIVE",
        },
      });
      const foreign = await db.chat.create({
        data: {
          tenantId: other.id,
          createdById: outsider.id,
          title: "Denied " + uuid(),
          type: "GROUP",
        },
      });
      const denied = await right.evaluate(
        async (id) =>
          (await fetch("/api/nest/chats/" + id + "/messages")).status,
        foreign.id,
      );
      assert.equal(denied, 403);
      assert.equal(await right.getByText(foreign.title).count(), 0);
    } finally {
      await db.tenant.delete({ where: { id: other.id } });
    }
    console.log("Realtime foreign history denied through authenticated BFF OK");
    const text = "Live " + uuid();
    const input = left.locator(".composer textarea");
    const sent = left.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        r.url().endsWith("/messages") &&
        r.ok(),
    );
    await input.fill(text);
    await input.press("Enter");
    await sent;
    for (const p of [right, tab, left]) {
      await msg(p, text).waitFor();
      assert.equal(await msg(p, text).count(), 1);
    }
    assert.ok(
      frames.includes(right) && frames.includes(tab) && tickets.size >= 3,
    );
    assert.equal(
      await right.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      true,
    );
    assert.equal(
      await input.evaluate((n) => document.activeElement === n),
      true,
    );
    console.log(
      "Realtime two clients, two tabs, HTTP keyboard send, private tickets and mobile OK",
    );
    await b.setOffline(true);
    await right
      .locator('[data-realtime="offline"]')
      .waitFor({ state: "attached" });
    const ids = [];
    for (let i = 0; i < 35; i++)
      ids.push(await send("Gap " + i + " " + uuid()));
    await b.setOffline(false);
    for (const p of [right, tab]) {
      await live(p);
      await p.locator('[data-message-id="' + ids.at(-1) + '"]').waitFor();
      const actual = await p
        .locator("[data-message-id]")
        .evaluateAll((nodes) => nodes.map((n) => n.dataset.messageId));
      assert.deepEqual(
        actual.filter((x) => ids.includes(x)),
        ids,
      );
      assert.equal(await msg(p, text).count(), 1);
    }
    console.log(
      "Realtime offline, rejoin and ordered HTTP recovery of 35 messages on both tabs OK",
    );
    await right.bringToFront();
    const scroll = right.locator(".message-scroll");
    const top = await scroll.evaluate((n) => {
      n.scrollTop = 80;
      return n.scrollTop;
    });
    assert.ok(top > 0);
    const extra = "Scroll " + uuid();
    await send(extra);
    await msg(right, extra).waitFor();
    assert.ok(Math.abs((await scroll.evaluate((n) => n.scrollTop)) - top) < 5);
    assert.equal(await msg(right, extra).count(), 1);
    console.log("Realtime append retains history scroll on mobile OK");
    await tab.close();
    let attempts = 0;
    await right.route("**/api/nest/realtime/ticket", (r) => {
      attempts++;
      return r.fulfill({ status: 503, body: "" });
    });
    // The UI can enter fallback on the first failure. Observe two actual
    // responses before checking delivery and the upper bound on attempts.
    let errorsSeen = 0;
    const repeated = right.waitForResponse(r =>
      r.url().endsWith("/realtime/ticket") && r.status() === 503 && ++errorsSeen === 2,
      {timeout: 10000});
    await right.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    await right
      .locator('[data-realtime="fallback"]')
      .waitFor({ state: "attached" });
    await repeated;
    assert.equal(errorsSeen,2);
    const fallback = "Fallback " + uuid();
    await send(fallback);
    await msg(right, fallback).waitFor();
    assert.ok(attempts >= 2 && attempts < 10);
    await right.unroute("**/api/nest/realtime/ticket");
    await live(right);
    assert.equal(await msg(right, fallback).count(), 1);
    console.log(
      "Realtime repeated 503, HTTP fallback, bounded reconnect and dedup OK",
    );
    const count = frames.filter((x) => x === right).length;
    headers = await login();
    const removal = await a.request.delete(
      base + "/chats/" + chatId + "/members/" + reader.id,
      { headers },
    );
    assert.equal(removal.status(), 200);
    const post = "After " + uuid();
    await send(post);
    await row(right).waitFor({ state: "detached" });
    assert.equal(frames.filter((x) => x === right).length, count);
    assert.equal(await msg(right, post).count(), 0);
    await left
      .getByRole("button", { name: "Открыть меню профиля", exact: true })
      .click();
    const loggedOut = left.waitForResponse(
      (r) => r.url().endsWith("/auth/logout") && r.ok(),
    );
    await left.locator(".profile-signout").click();
    await loggedOut;
    await left.locator("input[type=email]").waitFor();
    assert.deepEqual(errors, []);
    console.log("Realtime removal, stale socket denial and logout OK");
  } finally {
    await a.close();
    await b.close();
    await db.$disconnect();
  }
}
