import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import test from "node:test";
import { ConfigService } from "@nestjs/config";
import { FeatureFlagsController } from "../dist/feature-flags/controller.js";
import { prepareUpgrade, seed, snapshot } from "./upgrade-fixture.mjs";

test("populated 23 -> 24 expands only the tenant key check", async t => {
  const {db,names,copy,deploy}=await prepareUpgrade(t,23);
  await deploy(23);
  const {tenant,owner}=await seed(db,randomUUID());
  const tenantId=tenant.id, updatedBy=owner.id;
  const constraint=async()=>assert.deepEqual(await db.$queryRaw`SELECT conname::text AS name
    FROM pg_constraint WHERE conrelid='"TenantFeatureFlag"'::regclass AND contype='c' AND convalidated`,
    [{name:"TenantFeatureFlag_key_check"}]);
  await constraint();
  const add=(key,enabled=false)=>db.tenantFeatureFlag.create({data:{tenantId,key,enabled,updatedBy}});
  for(const key of ["voice_messages","video_messages","message_forwarding"]) await add(key,key==="video_messages");
  await db.invitation.create({data:{tenantId,invitedById:updatedBy,email:randomUUID()+"@example.test",
    tokenHash:randomBytes(32).toString("hex"),expiresAt:new Date(Date.now()+3600000)}});
  await db.auditLog.create({data:{tenantId,actorId:updatedBy,resourceType:"feature_flag",
    resourceId:"voice_messages",action:"admin.feature_flag.update"}});
  const state=async()=>({...await snapshot(db),audit:await db.auditLog.findMany(),
    invitations:await db.invitation.findMany(),flags:await db.tenantFeatureFlag.findMany({orderBy:{key:"asc"}})});
  const before=await state();
  const key="external_guests";
  await assert.rejects(add(key),/TenantFeatureFlag_key_check/);
  copy(names[23]);
  await deploy(24);
  await constraint();
  assert.deepEqual(await state(),before);
  await db.$executeRaw`ALTER TABLE "AuditLog" ADD CONSTRAINT external_audit_failure
    CHECK ("resourceId" <> 'external_guests')`;
  const api=new FeatureFlagsController(db,new ConfigService());
  await assert.rejects(api.update({tenantId,userId:updatedBy},key,{enabled:false},
    {id:randomUUID(),url:"/admin/feature-flags/"+key}),/external_audit_failure/);
  assert.deepEqual(await state(),before);
  assert.equal((await add(key)).enabled,false);
  assert.equal((await db.tenantFeatureFlag.update({where:{tenantId_key:{tenantId,key}},data:{enabled:true}})).enabled,true);
  for(const bad of ["unknown","calls","crm_sync",""," "]) await assert.rejects(add(bad),/TenantFeatureFlag_key_check/);
  await assert.rejects(add("x".repeat(33)),{code:"P2000"});
  const after=await state();
  await deploy(24);
  assert.deepEqual(await state(),after);
});
