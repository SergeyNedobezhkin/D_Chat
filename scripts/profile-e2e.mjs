import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function profileFlow(page, nest, urls) {
  const path = nest ? "/api/nest/profile" : "/api/profile";
  const modal = page.locator(".settings-dialog");
  const field = name => modal.locator("label").filter({has:page.getByText(name,{exact:true})}).locator("input,textarea,select");
  const save = modal.locator('button[type="submit"]');
  const open = async () => {
    await page.locator("nav button:visible").filter({hasText:/^Профиль$/}).first().click();
    await modal.locator("textarea").first().waitFor();
  };
  const id = randomUUID();
  const bio = "Проверка 日本\n"+id;
  const submit = async () => {
    const response = page.waitForResponse(r => r.url().endsWith(path) && r.request().method()==="PATCH" && r.status()!==401);
    await save.click();
    const res = await response;
    assert.equal(res.status(),200);
    await modal.locator(".is-saved").waitFor();
    return res.json();
  };
  const profileResponse = () => page.waitForResponse(r => r.url().endsWith(path) &&
    r.request().method()==="GET" && r.status()!==401);
  const initial = profileResponse();
  await open();
  assert.equal((await initial).status(),200);
  if (!nest) {
    await modal.locator("textarea").first().fill(bio);
    await submit();
    await page.reload();
    await open();
    assert.equal(await modal.locator("textarea").first().inputValue(),bio);
    await page.keyboard.press("Escape");
    console.log("Edge profile reload OK");
    return;
  }
  assert.equal(await modal.locator("nav button").count(),2);
  assert.equal(await modal.locator("aside select option").count(),2);
  await page.keyboard.press("Tab");
  assert.ok(await modal.evaluate(el => el.contains(document.activeElement)));
  const values = {
    "Имя и фамилия":"Тест "+id.slice(0,6), "Должность":"Разработка", "О себе":bio,
    "Персональный статус":"Запускаю релиз", "Эмодзи":"⚡",
  };
  for (const [label,value] of Object.entries(values)) await field(label).fill(value);
  const selects = { "Присутствие вручную":"focus", "Цвет профиля":"emerald", "Знак профиля":"creator" };
  for (const [label,value] of Object.entries(selects)) await field(label).selectOption(value);
  await field("Срок статуса").selectOption("four-hours");
  assert.equal((await (await initial).json()).bio,null);
  let attempts = 0;
  await page.route("**"+path, async route => {
    if (route.request().method()==="PATCH" && ++attempts===1) {
      return route.fulfill({status:500,json:{message:"test"}});
    }
    await route.continue();
  });
  await save.click();
  await modal.getByRole("alert").waitFor();
  assert.equal(await modal.locator(".is-saved").count(),0);
  assert.equal(await field("О себе").inputValue(),bio);
  const success = page.waitForResponse(r => r.url().endsWith(path) &&
    r.request().method()==="PATCH" && r.status()===200);
  await save.evaluate(button => {button.click(); button.click();});
  await modal.locator(".is-saved").waitFor();
  const saved = await (await success).json();
  assert.equal(attempts,2);
  assert.equal(saved.bio,bio);
  assert.equal(saved.profileBadge,"creator");
  assert.ok(Math.abs(Date.parse(saved.statusExpiresAt)-Date.now()-14400000)<60000);
  assert.ok(await page.evaluate(token => !JSON.stringify([sessionStorage,localStorage]).includes(token),id));
  await page.reload();
  const persisted = profileResponse();
  await open();
  assert.deepEqual(await (await persisted).json(),saved);
  for (const [label,value] of Object.entries({...values,...selects,"Срок статуса":saved.statusExpiresAt})) {
    assert.equal(await field(label).inputValue(),value);
  }
  await page.setViewportSize({width:390,height:844});
  // A fast reload can leave settings-enter translating the dialog during resize.
  const layout = await modal.evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const scroll = el.querySelector(".settings-scroll");
    return {
      dialogOverflow: el.scrollWidth - el.clientWidth,
      contentOverflow: scroll.scrollWidth - scroll.clientWidth,
      bottomOverflow: el.getBoundingClientRect().bottom - innerHeight,
    };
  });
  for (const [dimension, pixels] of Object.entries(layout)) {
    assert.ok(pixels <= 1, dimension + " = " + pixels + "px at 390x844");
  }
  for (const label of Object.keys(values).slice(1)) await field(label).fill("");
  await field("Срок статуса").selectOption("never");
  const cleared = await submit();
  for (const key of ["bio","jobTitle","statusText","statusEmoji","statusExpiresAt"]) assert.equal(cleared[key],null);
  await page.setViewportSize({width:1400,height:940});
  // Use the real UI/BFF retry path. Set a short server deadline only for this fixture.
  await page.route("**"+path, async route => {
    if (route.request().method() !== "PATCH") return route.fallback();
    const data = route.request().postDataJSON();
    assert.equal(data.statusText,"Временно");
    assert.ok(data.statusExpiresAt);
    await route.continue({postData: JSON.stringify({...data,
      statusExpiresAt:new Date(Date.now()+20000).toISOString()})});
  });
  await field("Персональный статус").fill("Временно");
  await field("Срок статуса").selectOption("hour");
  const temporary = await submit();
  assert.equal(temporary.statusText,"Временно");
  assert.equal(await field("Срок статуса").inputValue(),temporary.statusExpiresAt);
  assert.equal(await field("Персональный статус").inputValue(),"Временно");
  await page.waitForFunction(() => !Array.from(document.querySelectorAll(".settings-dialog input"))
    .some(input=>input.value==="Временно"));
  await page.keyboard.press("Escape");
  const expired = profileResponse();
  await open();
  assert.equal((await (await expired).json()).statusText,null);
  assert.equal(await field("Присутствие вручную").inputValue(),"focus");
  await modal.locator('input[type="file"]').setInputFiles({name:"photo.png", mimeType:"image/png",
    buffer:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64")});
  await modal.getByText("Удалить фото").click();
  await modal.getByText("Удалить фото").waitFor({state:"detached"});
  await modal.getByRole("button",{name:"Раздел настроек: Уведомления"}).click();
  const toggle = modal.locator("label.settings-switch").filter({hasText:"Новые сообщения"});
  const changed = page.waitForResponse(r=>r.url().endsWith("/notifications/preferences") &&
    r.request().method()==="PATCH" && r.status()!==401);
  await toggle.locator("strong").click();
  assert.ok((await changed).ok());
  await page.keyboard.press("Escape");
  assert.ok(!urls.some(url=>url.includes("/api/profile")));
  console.log("NestJS profile desktop/mobile, failure/retry, reload, clear, avatar, notifications OK");
}
