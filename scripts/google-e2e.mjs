import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { googleFixture } from "../apps/api/test/google-fixture.mjs";

import { githubFixture } from "../apps/api/test/github-fixture.mjs";

export async function googlePreview(browser) {
  await preview(browser, "google");
}

export async function githubPreview(browser) {
  await preview(browser, "github");
}

async function preview(browser, provider) {
  const github = provider === "github";
  const fixture = github ? githubFixture : googleFixture;
  const label = github ? "GitHub" : "Google";
  const cookieName = "dchat-" + provider + "-local";
  const origin = "http://localhost:13300";
  const callback = origin + "/api/nest/auth/oauth/" + provider + "/callback";
  const headersCheck = await browser.newContext();
  try {
    const bad = await headersCheck.request.get(callback, { maxRedirects: 0 });
    assert.equal(bad.status(), 303);
    assert.equal(bad.headers().location, "/?authError=OAUTH_FLOW_INVALID");
    assert.match(
      bad.headers()["set-cookie"],
      new RegExp("^" + cookieName + "=; Max-Age=0; HttpOnly; SameSite=Lax; Path=" + new URL(callback).pathname),
    );
  } finally {
    await headersCheck.close();
  }
  const person = {
    id: BigInt("0x"+randomUUID().replaceAll("-","")).toString(),
    sub: randomUUID(),
    email: randomUUID() + "@example.test",
    name: "Тест " + label,
    email_verified: true,
  };
  for (const mode of ["success", "repeat", "pending", "error", "disabled"]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const logs = [];
    const secrets = [];
    page.on("console", (message) => logs.push(message.text()));
    page.on("pageerror", (error) => logs.push(error.message));
    try {
      await fixture({
        enabled: mode !== "disabled",
        policy: mode === "pending" ? "required" : "automatic",
      });
      let navigations = 0;
      await page.route(github ? "https://github.com/**" : "https://accounts.google.com/**", async (route) => {
        navigations++;
        const url = new URL(route.request().url());
        const q = url.searchParams;
        assert.equal(url.pathname, github ? "/login/oauth/authorize" : "/o/oauth2/v2/auth");
        assert.equal(q.get("redirect_uri"), callback);
        assert.equal(q.get("scope"), github ? "read:user user:email" : "openid email profile");
        assert.equal(q.get("code_challenge_method"), "S256");
        assert.ok(q.get("state") && q.get("code_challenge"));
        if (github) {
          assert.deepEqual(q.getAll("client_id"), ["Iv1.8a61f9b3a7aba766"]);
          assert.equal(q.has("nonce"), false);
        } else assert.ok(q.get("nonce"));
        const temp = (await context.cookies()).find((c) => c.name === cookieName);
        assert.ok(temp?.httpOnly && temp.sameSite === "Lax" && temp.path === new URL(callback).pathname);
        secrets.push(temp.value, temp.value.split(".")[1], q.get("state"));
        if (!github) secrets.push(q.get("nonce"));
        const result = new URL(callback);
        result.searchParams.set("state", q.get("state"));
        if (mode === "error") result.searchParams.set("error", "access_denied");
        else {
          const address = mode === "pending" ? randomUUID()+"@example.test" : person.email;
          const code = await fixture(github ? {
            profile: { id: mode === "pending" ? "99"+person.id : person.id, name:person.name, email:"ignored@example.test" },
            emails: [{email:address,verified:true,primary:true}],
            challenge:q.get("code_challenge"),
          } : {
            profile:
              mode === "pending"
                ? { ...person, email: randomUUID() + "@example.test", sub: randomUUID() }
                : person,
            nonce: q.get("nonce"),
            challenge: q.get("code_challenge"),
          });
          result.searchParams.set("code", code);
          secrets.push(code);
        }
        await route.fulfill({
          contentType: "text/html",
          body: "<script>location.replace(" + JSON.stringify(result.href) + ")</script>",
        });
      });
      const availability = page.waitForResponse((r) => r.url().endsWith("/"+provider+"/availability"));
      await page.goto(origin);
      assert.equal((await (await availability).json()).available, mode !== "disabled");
      const button = page.getByRole("button", { name: new RegExp(label) });
      if (mode === "disabled") {
        await page.locator('input[type="email"]').waitFor();
        await page.getByRole("button", {name: github ? /Google/ : /GitHub/}).waitFor();
        assert.equal(await button.count(), 0);
        continue;
      }
      // Chromium can omit the intermediate cross-process 303 from page response events.
      const ok = mode === "success" || mode === "repeat";
      const target =
        origin +
        (ok
          ? "/"
          : mode === "pending"
            ? "/?access=pending&provider="+provider
            : "/?authError=OAUTH_FLOW_INVALID");
      const finished = page.waitForResponse(
        (r) => r.request().isNavigationRequest() && r.url() === target,
      );
      await button.click();
      assert.equal((await finished).status(), 200);
      assert.equal(navigations, 1);
      await page.waitForURL(origin + "/");
      if (ok) {
        const session = (await context.cookies()).find((c) => c.name === "dchat-nest-local");
        assert.ok(session?.httpOnly && session.sameSite === "Strict" && session.path === "/api/nest");
        secrets.push(session.value);
        await page.reload();
        const me = await context.request.get(origin + "/api/nest/auth/me");
        assert.equal(me.status(), 200);
        assert.equal((await me.json()).email, person.email);
      } else {
        await page
          .locator(mode === "pending" ? ".welcome-access-pending" : ".welcome-form-error")
          .first()
          .waitFor();
        assert.equal((await context.request.get(origin + "/api/nest/auth/me")).status(), 401);
      }
      assert.ok(!(await context.cookies()).some((c) => c.name === cookieName));
      const trace = await page.evaluate(async () => {
        const records = [];
        for (const { name } of await indexedDB.databases()) {
          if (!name) continue;
          const db = await new Promise((resolve, reject) => {
            const r = indexedDB.open(name);
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
          });
          try {
            for (const store of db.objectStoreNames) {
              records.push(
                await new Promise((resolve, reject) => {
                  const r = db.transaction(store).objectStore(store).getAll();
                  r.onsuccess = () => resolve(r.result);
                  r.onerror = () => reject(r.error);
                }),
              );
            }
          } finally {
            db.close();
          }
        }
        return JSON.stringify([
          localStorage,
          sessionStorage,
          records,
          document.cookie,
          history.state,
          location.href,
        ]);
      });
      const observed = trace + JSON.stringify(logs);
      assert.ok(!secrets.some((s) => observed.includes(s)));
      assert.ok(
        !/fixture-access-|github-fixture-|accessToken|refreshToken|code_verifier|eyJ[\w-]+\.[\w-]+\./.test(observed),
      );
      console.log(label, "fixture", mode, "OK");
    } finally {
      await context.close();
      await fixture({ enabled: true, policy: "automatic" });
    }
  }
  console.log(label, "unavailable config OK");
}
