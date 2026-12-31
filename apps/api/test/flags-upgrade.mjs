import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import test from "node:test";
import { ConfigService } from "@nestjs/config";
import { FeatureFlagsController } from "../dist/feature-flags/controller.js";
import { insertLegacyMedia, legacyMedia, prepareUpgrade, seed, snapshot } from "./upgrade-fixture.mjs";

const hash = () => randomBytes(32).toString("hex");

test("populated tenant flags upgrade 22 -> 23 and audit rollback", async t => {
  const { db, names, copy, deploy } = await prepareUpgrade(t, 22);
  await deploy(22);
  const { tenant, owner } = await seed(db, randomUUID());
  const binding = { tenantId: tenant.id, userId: owner.id };
  const expiresAt = new Date(Date.now()+60000);
  await db.user.update({where:{id:owner.id}, data:{
    tokenVersion:7, avatarUrl:"/api/v1/users/" + owner.id + "/avatar",
  }});
  const pending = await db.user.findFirstOrThrow({where:{status:"SUSPENDED"}});
  await db.user.update({where:{id:pending.id}, data:{status:"INVITED",passwordHash:null}});
  for (const provider of ["google","github"]) {
    await db.authIdentity.create({data:{...binding,provider,subject:randomUUID(),activatedAt:new Date()}});
  }
  await db.authIdentity.create({data:{...binding,userId:pending.id,provider:"github",subject:randomUUID()}});
  await db.auditLog.create({data:{tenantId:tenant.id,actorId:owner.id,resourceType:"user",
    resourceId:pending.id,action:"admin.user.oauth_approved"}});
  await insertLegacyMedia(db,{tenantId:tenant.id,uploaderId:owner.id,purpose:"AVATAR",
    objectKey:randomUUID(),fileName:"test.png",mimeType:"image/png",size:128});
  await db.emailVerification.create({data:{...binding,challengeHash:hash(),passwordHash:hash(),codeHash:hash(),expiresAt}});
  await db.passwordRecovery.create({data:{...binding,purpose:"password-reset",credential:hash(),secretHash:hash(),expiresAt}});
  const state = async () => ({ ...await snapshot(db),
    identities: await db.authIdentity.findMany({orderBy:{subject:"asc"}}),
    audit: await db.auditLog.findMany(), media: await db.mediaObject.findMany({select:legacyMedia}),
    verification: await db.emailVerification.findMany(), recovery: await db.passwordRecovery.findMany(),
  });

  await db.user.update({where:{id:owner.id},data:{bio:randomUUID(),profileBadge:"creator",presenceState:"dnd"}});
  const full = async () => ({...await state(), profiles:await db.$queryRaw`SELECT * FROM "User" ORDER BY id`});
  const before = await full();
  copy(names[22]);
  await deploy(23);
  assert.deepEqual(await full(),before);
  assert.equal(await db.tenantFeatureFlag.count(),0);
  const api = new FeatureFlagsController(db,new ConfigService());
  const req = {id:randomUUID(),url:"/admin/feature-flags/message_forwarding"};
  await db.$executeRaw`ALTER TABLE "AuditLog" ADD CONSTRAINT simulate_flag_failure
    CHECK (action <> 'admin.feature_flag.update')`;
  await assert.rejects(api.update(binding,"message_forwarding",{enabled:false},req),/simulate_flag_failure/);
  assert.equal(await db.tenantFeatureFlag.count(),0);
  assert.deepEqual(await full(),before);
  const add = data=>db.tenantFeatureFlag.create({data:{
    tenantId:tenant.id,updatedBy:owner.id,key:"voice_messages",enabled:false,...data,
  }});
  await assert.rejects(add({key:"calls"}),/check constraint/i);
  await add({});
  await assert.rejects(add({}),{code:"P2002"});
  const other = await db.tenant.create({data:{slug:randomUUID(),name:"Other"}});
  await assert.rejects(add({tenantId:other.id}),{code:"P2003"});
  await assert.rejects(db.$executeRaw`INSERT INTO "TenantFeatureFlag"
    ("tenantId","updatedBy",key,enabled,"updatedAt") VALUES
    (${tenant.id}::uuid,${owner.id}::uuid,'video_messages',null,now())`, /23502/);
});
