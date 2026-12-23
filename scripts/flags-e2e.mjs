import assert from "node:assert/strict";

export async function featureFlagsPreview(page, row, message, urls) {
  const origin = new URL(page.url()).origin;
  const admin = "/api/nest/admin/feature-flags";
  const path = admin + "/message_forwarding";
  const section = page.getByRole("button",{name:"Функции",exact:true});
  const toggle = page.getByRole("switch",{name:"Пересылка сообщений"});
  const response = (url,method="GET")=>page.waitForResponse(r=>
    r.url()===origin+url && r.request().method()===method && r.status()!==401);
  const open = async()=>{
    const loaded = response(admin);
    await section.click();
    await toggle.waitFor();
    const res = await loaded;
    assert.equal(res.status(),200);
    const {flags} = await res.json();
    assert.deepEqual(flags.map(f=>f.key),["voice_messages","video_messages","message_forwarding","external_guests"]);
    assert.equal(await page.getByRole("switch").count(),4);
    return flags;
  };
  const messenger = async enabled=>{
    const loaded = response("/api/nest/feature-flags");
    await page.goto(origin);
    await row.click();
    await message.waitFor();
    assert.deepEqual(await (await loaded).json(),{
      voice_messages:false,video_messages:false,message_forwarding:enabled,external_guests:true,
    });
    for (const name of ["Записать голосовое сообщение","Записать видеосообщение"]) {
      assert.ok(await page.getByRole("button",{name,exact:true}).first().isDisabled());
    }
    await message.click({button:"right"});
    const item = page.getByRole("menuitem",{name:"Переслать",exact:true});
    await item.waitFor();
    assert.equal(await item.isEnabled(),enabled);
    await page.keyboard.press("Escape");
  };
  await page.goto(origin+"/admin");
  const baseline = await open();
  assert.ok(baseline.every(f=>f.enabled));
  assert.deepEqual(baseline.map(f=>f.effectiveEnabled),[false,false,true,true]);
  await toggle.focus();
  assert.ok(await toggle.evaluate(el=>document.activeElement===el));
  let confirmations = 0;
  let accepted = false;
  const confirm = async dialog=>{
    confirmations++;
    if (accepted) await dialog.accept();
    else await dialog.dismiss();
  };
  page.on("dialog",confirm);
  try {
    await toggle.press("Enter");
    assert.equal(confirmations,1);
    assert.equal(await toggle.getAttribute("aria-checked"),"true");
    accepted = true;
    await page.route("**"+path,route=>route.fulfill({status:500,json:{message:"test"}}),{times:1});
    await toggle.click();
    await page.getByRole("alert").waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"),"true");
    const retry = response(admin);
    await page.getByRole("button",{name:"Повторить загрузку"}).click();
    assert.deepEqual((await (await retry).json()).flags,baseline);
    await toggle.waitFor();
    const saved = response(path,"PATCH");
    await toggle.evaluate(button=>{button.click();button.click();});
    assert.equal((await saved).status(),200);
    await page.getByText("Настройки функций сохранены.").waitFor();
    assert.equal(confirmations,3);
    assert.equal(await toggle.getAttribute("aria-checked"),"false");
    await page.reload();
    const flags = await open();
    assert.equal(flags[2].enabled,false);
    assert.equal(flags[2].effectiveEnabled,false);
    await page.setViewportSize({width:390,height:844});
    await toggle.scrollIntoViewIfNeeded();
    assert.ok(await toggle.evaluate(el=>{
      const bounds=el.getBoundingClientRect();
      return bounds.left>=0 && bounds.right<=innerWidth+1 &&
        document.documentElement.scrollWidth<=innerWidth+1;
    }));
    await page.setViewportSize({width:1400,height:940});
    await messenger(false);
    await page.goto(origin+"/admin");
    await open();
    await page.setViewportSize({width:390,height:844});
    await toggle.click();
    await page.getByText("Настройки функций сохранены.").waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"),"true");
    await page.setViewportSize({width:1400,height:940});
    await messenger(true);
    assert.ok(urls.every(url=>!url.includes("/api/admin/feature-flags")));
    console.log("NestJS flags admin, confirmation, retry, duplicate, mobile, effective GET and messenger OK");
  } finally { page.off("dialog",confirm); }
}
