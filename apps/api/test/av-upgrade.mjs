import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { ConfigService } from "@nestjs/config";
import { insertLegacyMedia, legacyMedia, prepareUpgrade, seed } from "./upgrade-fixture.mjs";
import { seedStorage, stored, direct } from "./minio-check.mjs";
import { ScanService } from "../dist/modules/media/scan.service.js";
import { MediaStorage } from "../dist/modules/media/storage.js";
import { readable } from "../dist/modules/media/clam.js";

test("populated 25 -> 26 retains links, quarantines existing objects and skips deleted", async t => {
  const { db, names, copy, deploy, url } = await prepareUpgrade(t, 25);
  await deploy(25);
  const { tenant, owner } = await seed(db, randomUUID());
  const tenantId = tenant.id, uploaderId = owner.id;
  const chatId = (await db.chat.findFirstOrThrow()).id;
  const avatarUrl = "/api/v1/users/" + uploaderId + "/avatar";
  await db.user.update({where:{id:uploaderId},data:{avatarUrl}});
  const body = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
  const create = (data) => insertLegacyMedia(db,{
    tenantId,uploaderId,objectKey:randomUUID(),fileName:randomUUID()+".png",
    mimeType:"image/png",size:body.length,purpose:"ATTACHMENT",...data,
  });
  const file = await create({chatId});
  const avatar = await create({purpose:"AVATAR"});
  const removed = await create({chatId,status:"DELETED",deletedAt:new Date()});
  const message = await db.message.create({data:{tenantId,chatId,senderId:uploaderId,mediaId:file.id,kind:"FILE"}});
  const snapshot = () => Promise.all([
    db.mediaObject.findMany({select:legacyMedia,orderBy:{id:"asc"}}),
    db.message.findUniqueOrThrow({where:{id:message.id}}),
    db.user.findUniqueOrThrow({where:{id:uploaderId},select:{avatarUrl:true}}),
  ]);
  const before = await snapshot();
  await seedStorage(t,[file,avatar],body);
  copy(names[25]);
  await deploy(26);
  assert.deepEqual(await snapshot(),before);
  process.env.DCHAT_AV_PORT="13312";
  const client = new PrismaClient({datasourceUrl:url});
  const config = new ConfigService({API_PREFIX:"api/v1",DCHAT_S3_ENDPOINT:direct});
  const storage = new MediaStorage(config,client);
  t.after(async()=>{storage.onModuleDestroy();await client.$disconnect()});
  assert.equal(await client.mediaObject.count({where:readable}),0);
  assert.equal(await client.mediaObject.count({where:{scanStatus:"PENDING",scanAttempts:0}}),3);
  const worker = new ScanService(client,storage,config);
  await Promise.all([worker.runOne(),new ScanService(client,storage,config).runOne()]);
  await worker.runOne();
  assert.equal(await client.mediaObject.count({where:readable}),2);
  assert.equal(await client.mediaObject.count({where:{id:removed.id,status:"DELETED",scanAttempts:0}}),1);
  assert.equal(await client.auditLog.count({where:{action:"media.scan"}}),2);
  assert.deepEqual(await snapshot(),before);
  for (const row of [file,avatar]) await stored(row,body);
});
