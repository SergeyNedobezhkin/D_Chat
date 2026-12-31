import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import test from "node:test";
import { ConfigService } from "@nestjs/config";
import { AuthService } from "../dist/auth/auth.service.js";
import { insertLegacyMedia, legacyMedia, prepareUpgrade, seed, snapshot } from "./upgrade-fixture.mjs";

const hash = () => randomBytes(32).toString("hex");

test("populated profile upgrade 21 -> 22 preserves identity, approval and content", async t => {
  const { db, names, copy, deploy } = await prepareUpgrade(t, 21);
  await deploy(21);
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
  const before = await state();
  copy(names[21]);
  await deploy(22);
  assert.deepEqual(await state(), before);
  const rows = await db.$queryRaw`SELECT "jobTitle",bio,"presenceState","statusEmoji","statusText",
    "statusExpiresAt","accentColor","profileBadge" FROM "User"`;
  assert.equal(rows.length, 2);
  for (const row of rows) assert.deepEqual(row, {
    jobTitle: null, bio: null, presenceState: "available", statusEmoji: null,
      statusText: null, statusExpiresAt: null, accentColor: "sapphire", profileBadge: "none",
  });
  for (const data of [{presenceState:"DND"}, {accentColor:"red"}, {profileBadge:"admin"}]) {
    await assert.rejects(db.user.update({where:{id:owner.id},data}), /check constraint/i);
  }
  await assert.rejects(db.user.update({where:{id:owner.id},data:{bio:"x".repeat(281)}}), {code:"P2000"});
  assert.deepEqual(await state(), before);

  // The database belongs only to this fixture. Fail the audit insert after the User update.
  await db.$executeRaw`ALTER TABLE "AuditLog" ADD CONSTRAINT simulate_audit_failure
    CHECK (action <> 'profile.updated')`;
  const auth = new AuthService(db, null, new ConfigService({
    JWT_ACCESS_TTL_SECONDS: 60, REFRESH_TOKEN_TTL_DAYS: 1,
  }));
  await assert.rejects(auth.updateProfile(binding, {displayName:"Rollback"}, randomUUID()),
    /simulate_audit_failure/);
  assert.deepEqual(await state(), before);
});
