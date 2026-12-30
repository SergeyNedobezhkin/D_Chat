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
    const otherTitle = "Unread " + uuid().slice(0, 8);
    const second = await a.request.post(base + "/chats", {
      headers,
      data: {
        title: otherTitle,
        clientNonce: uuid(),
        type: "GROUP",
        memberIds: [reader.id],
      },
    });
    assert.equal(second.status(), 201);
    const otherId = (await second.json()).chat.id;
    const send = async (text, id = chatId) => {
      const data = { text, clientMessageId: uuid() };
      const post = () =>
        a.request.post(base + "/chats/" + id + "/messages", {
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
    // Hold a real read before commit, then hold the old list snapshot until
    // the UI has acknowledged the read. Observe even a one-render rollback.
    const background = (p) =>
      p.locator(".conversation-row").filter({ hasText: otherTitle });
    const badge = (p) => background(p).locator("b");
    const pagePattern = "**/api/nest/chats/page?*";
    const readPattern = "**/api/nest/chats/" + otherId + "/read";
    const wake = (p) =>
      p.evaluate(() => window.dispatchEvent(new Event("focus")));
    const isList = (r) => r.url().includes("/api/nest/chats/page?") && r.ok();
    const first = await send("Deferred " + uuid(), otherId);
    await badge(tab).filter({ hasText: /^1$/ }).waitFor();
    assert.equal(await msg(tab, text).count(), 1);
    const gate = () => Promise.withResolvers();
    const read = gate(),
      release = gate();
    const bounded = async (promise) => {
      let timer;
      try {
        return await Promise.race([
          promise,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(Error("Deferred read barrier timed out")),
              15000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    const race = async (confirm) => {
      const served = gate(),
        snapshot = gate(),
        apply = gate();
      try {
        let held = false;
        await tab.route(pagePattern, async (route) => {
          if (held) return route.continue();
          const old = await route.fetch();
          if (!old.ok()) return route.fulfill({ response: old });
          held = true;
          const body = await old.json();
          snapshot.resolve(
            body.items?.find((c) => c.id === otherId)?.unreadCount,
          );
          await apply.promise;
          try {
            await route.fulfill({ response: old });
            served.resolve();
          } catch (e) {
            served.reject(e);
          }
        });
        await wake(tab);
        assert.equal(await bounded(snapshot.promise), 1);

        await confirm();
        await badge(tab).waitFor({ state: "detached" });
        await tab.evaluate((name) => {
          window.rollback = [];
          window.observer = new MutationObserver(() => {
            const row = [
              ...document.querySelectorAll(".conversation-row"),
            ].find((n) => n.textContent.includes(name));
            const value = row?.querySelector("b")?.textContent;
            if (value) window.rollback.push(value);
          });
          window.observer.observe(document.body, {
            subtree: true,
            childList: true,
            characterData: true,
          });
        }, otherTitle);
        const delayed = tab.waitForResponse(isList);
        apply.resolve();
        await delayed;
        const fresh = tab.waitForResponse(isList);
        await wake(tab);
        await fresh;
        const observed = await tab.evaluate(() => {
          window.observer.disconnect();
          return window.rollback;
        });
        assert.deepEqual(
          observed,
          [],
          "BUG-006: unread reappeared after confirmed read",
        );
      } finally {
        apply.resolve();
        await bounded(served.promise);
        await tab.unroute(pagePattern);
      }
    };
    await tab.route(
      readPattern,
      async (route) => {
        read.resolve(route.request().postDataJSON().messageId);
        await release.promise;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await background(tab).click();
      assert.equal(await bounded(read.promise), first);
      await race(async () => {
        const ack = tab.waitForResponse(
          (r) =>
            r.url().endsWith("/" + otherId + "/read") && r.status() === 204,
        );
        release.resolve();
        await ack;
      });
    } finally {
      release.resolve();
    }
    await row(tab).click();
    await msg(tab, text).waitFor();
    console.log(
      "Deferred list after confirmed read preserves zero without transient rollback OK",
    );
    const newer = "New incoming " + uuid();
    const nextId = await send(newer, otherId);
    await badge(tab).filter({ hasText: /^1$/ }).waitFor();
    assert.equal(await msg(tab, text).count(), 1);
    const marker = async () =>
      (
        await db.chatMember.findFirstOrThrow({
          where: { userId: reader.id, chatId: otherId },
        })
      ).lastReadAt?.toISOString();
    const created = async (id) =>
      (
        await db.message.findUniqueOrThrow({ where: { id } })
      ).createdAt.toISOString();
    assert.equal(await marker(), await created(first));
    const failed = tab.waitForResponse(
      (r) => r.url().endsWith("/" + otherId + "/read") && r.status() === 503,
    );
    await tab.route(readPattern, (r) => r.fulfill({ status: 503, body: "" }), {
      times: 1,
    });
    await background(tab).click();
    await failed;
    await msg(tab, newer).waitFor();
    await row(tab).click();
    await msg(tab, text).waitFor();
    assert.equal(await badge(tab).textContent(), "1");
    assert.equal(await marker(), await created(first));
    await right.setViewportSize({ width: 1280, height: 840 });
    await right.bringToFront();
    await race(async () => {
      const ack = right.waitForResponse(
        (r) => r.url().endsWith("/" + otherId + "/read") && r.status() === 204,
      );
      await background(right).click();
      await ack;
      assert.equal(await marker(), await created(nextId));
      assert.equal(await msg(tab, text).count(), 1);
    });
    await row(right).click();
    await msg(right, text).waitFor();
    await right.setViewportSize({ width: 390, height: 844 });
    console.log(
      "New background unread, failed receipt and second tab read before delayed list OK",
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
    const repeated = right.waitForResponse(
      (r) =>
        r.url().endsWith("/realtime/ticket") &&
        r.status() === 503 &&
        ++errorsSeen === 2,
      { timeout: 10000 },
    );
    await right.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    await right
      .locator('[data-realtime="fallback"]')
      .waitFor({ state: "attached" });
    await repeated;
    assert.equal(errorsSeen, 2);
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
