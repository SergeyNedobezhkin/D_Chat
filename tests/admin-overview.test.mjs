import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ConfigService } from "@nestjs/config";
import { AdminOverviewController, readOverview } from "../apps/api/dist/admin-overview.controller.js";

const source = path => readFileSync(new URL("../"+path,import.meta.url),"utf8");
const config = new ConfigService({DCHAT_MEDIA_PREVIEW_TENANT_IDS:""});
const tenantId = "sample";
const now = new Date("2026-03-29T01:00:00Z");
const db = {
  user:{groupBy:async()=>[{status:"ACTIVE",_count:{_all:3}}]},
  chat:{count:async()=>0},
  invitation:{count:async({where})=>{assert.deepEqual(where,{tenantId,status:"PENDING",expiresAt:{gt:now}});return 1;}},
  messageReport:{count:async({where})=>{assert.deepEqual(where,{tenantId,status:{in:["open","reviewing"]}});return 2;}},
  message:{count:async({where})=>{
    assert.deepEqual(where,{tenantId,createdAt:{gte:new Date("2026-03-28T01:00:00Z")}});return 4;
  }},
  auditLog:{findMany:async({take,select,where})=>{
    assert.equal(take,6);
    assert.deepEqual(where,{tenantId});
    assert.deepEqual(Object.keys(select).sort(),["action","actor","id","occurredAt"]);
    return [{id:"id",action:"test",actor:null,occurredAt:now,metadata:{secret:true}}];
  }},
  tenantFeatureFlag:{findMany:async()=>[]},
};

test("overview projects native counts, safe audit and actual runtime restrictions",async()=>{
  const data = await readOverview(db,config,tenantId,now);
  assert.deepEqual(data.counts,{usersActive:3,usersInvited:0,usersSuspended:0,usersRevoked:0,
    chatsTotal:0,invitesPending:1,reportsOpen:2,messages24h:4});
  assert.deepEqual(data.recentAudit,[{id:"id",action:"test",actorName:null,occurredAt:now.toISOString()}]);
  assert.deepEqual(data.featureFlags.map(f=>f.effectiveEnabled),[false,false,true,true]);
  for(const count of [-1,1.5,Number.MAX_SAFE_INTEGER+1]){
    await assert.rejects(readOverview({...db,chat:{count:async()=>count}},config,tenantId,now));
  }
});

test("overview rejects overrides before reads and masks database errors",async()=>{
  assert.deepEqual(Reflect.getMetadata("dchat:roles",AdminOverviewController),["OWNER","ADMIN"]);
  const api = new AdminOverviewController({...db,chat:{count:async()=>{throw Error("SQL secret");}}},config);
  const url = "/api/v1/admin/overview";
  for(const request of [{url:url+"?now=1",headers:{}},{url,headers:{"content-length":"3"}}]){
    await assert.rejects(api.get({tenantId},request),e=>e.getStatus()===400);
  }
  await assert.rejects(api.get({tenantId},{url,headers:{}}),e=>e.getStatus()===500&&!JSON.stringify(e).includes("secret"));
  assert.match(source("apps/api/src/main.ts"),/admin\/overview[\s\S]{0,180}no-store/);
});

test("overview is the initial unpaginated section with abort, retry and responsive cards",()=>{
  const ui=source("app/admin/NestAdmin.tsx");
  for(const marker of ['useState<Section>("overview")','signal.aborted','controller.abort()', 'Повторить загрузку',
    'Обновить','Событий пока нет','styles.metricGrid','styles.overviewSplit','styles.previewBar']) assert.ok(ui.includes(marker),marker);
  assert.doesNotMatch(ui,/admin\/chats|chatsActive/);
});
