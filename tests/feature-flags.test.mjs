import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ConfigService } from "@nestjs/config";
import { parseFlag, projectFlags, enforce } from "../apps/api/dist/feature-flags/policy.js";

const tenant = "tenant";
const config = new ConfigService({DCHAT_MEDIA_PREVIEW_TENANT_IDS:tenant,DCHAT_VIDEO_MESSAGES_ENABLED:false,
  DCHAT_VOICE_MESSAGES_ENABLED:true});
const keys = ["voice_messages","video_messages","message_forwarding","external_guests"];

test("only exact supported keys and strict booleans are accepted", () => {
  for (const key of keys) for (const enabled of [true,false]) {
    assert.deepEqual(parseFlag(key,{enabled}), {key,enabled});
  }
  for (const key of ["", "calls","crm_sync","external_guests ","VOICE_MESSAGES","voice_messages ",
    "voice_messages\n","x".repeat(300),"constructor"]) {
    assert.throws(()=>parseFlag(key,{enabled:true}),{status:400});
  }
  for (const bad of [null, [], 1, {}, "false", {enabled:0},{enabled:null},{enabled:"true"},
    {enabled:true,tenantId:tenant},{enabled:false,other:1}]) {
    assert.throws(()=>parseFlag(keys[0],bad),{status:400});
  }
});

test("projection keeps preference separate from preview and never leaks other fields", () => {
  const view = projectFlags([],config,tenant);
  assert.deepEqual(view.flags.map(f=>f.key),keys);
  assert.ok(view.flags.every(f=>f.enabled && f.scope==="tenant" && f.updatedAt===null && f.updatedBy===null));
  assert.deepEqual(view.effective,{voice_messages:true,video_messages:false,message_forwarding:true,external_guests:true});
  assert.equal(projectFlags([],config,"other").effective.voice_messages,false);
  const hidden = projectFlags([{key:keys[0],enabled:false,email:"hidden",updatedAt:new Date(),updatedBy:"user"}],config,tenant);
  assert.equal(hidden.effective.voice_messages,false);
  assert.ok(!JSON.stringify(hidden).includes("hidden"));
  assert.throws(()=>enforce(hidden.effective,"VOICE",false), {status:403});
  for (const kind of ["TEXT","FILE","VOICE","VIDEO"]) {
    assert.throws(()=>enforce({...view.effective,message_forwarding:false},kind,true),
      e=>e.getStatus()===403 && e.getResponse().code==="FEATURE_DISABLED");
  }
  enforce(hidden.effective,"FILE",false);
});

test("Nest flags guard source lookup and commit, admin uses RBAC, confirmation and BFF", () => {
  const read = path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
  const chat = read("apps/api/src/modules/chat/chat.service.ts").split("async sendMessage(")[1];
  assert.match(chat,/enforce\([\s\S]*forwardedSource = await[\s\S]*prepareCopy\([\s\S]*enforce\([\s\S]*transaction.message.create/);
  assert.match(read("apps/api/src/feature-flags/controller.ts"),/@Roles\("OWNER", "ADMIN"\)/);
  assert.match(read("app/admin/NestAdmin.tsx"),/window.confirm\([\s\S]*admin\/feature-flags/);
  assert.match(read("app/DChatShell.tsx"),/readOnly && featureFlags.message_forwarding === false/);
  assert.match(read("worker/nest-bff.ts"),/feature-flags/);
  for (const key of [...keys,"crm_sync","calls","external_guests"]) assert.ok(read("lib/server/admin.ts").includes('key: "'+key+'"'));
});
