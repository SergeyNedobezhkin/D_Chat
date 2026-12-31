import { waitScan, pollVerdict, fixture } from "./minio-check.mjs";
import { stored, download } from "./minio-check.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";

assert.equal(process.env.DCHAT_AUTH_SECRET,"integration-only-secret-for-disposable-services");
const db = new PrismaClient();
const tenantId = randomUUID(), foreign = randomUUID();
const password = randomUUID();
const base = "http://127.0.0.1:13307/api/v1";
const admin = "/admin/feature-flags";
const keys = ["voice_messages","video_messages","message_forwarding","external_guests"];
const [voice,video,forward] = keys;

async function request(path, token, body) {
  const response = await fetch(base+path,{
    method:body===undefined ? "GET" : path.startsWith(admin) ? "PATCH" : "POST",
    headers:{"content-type":"application/json",...(token ? {authorization:"Bearer "+token} : {})},
    body:JSON.stringify(body),
  });
  assert.ok(response.status<500, path+" "+response.status);
  const data = await response.json();
  if (path.startsWith(admin) || path.startsWith("/feature-flags")) {
    assert.match(response.headers.get("cache-control")??"",/no-store/);
    const raw = JSON.stringify(data);
    assert.ok(!raw.includes(tenantId) && !raw.includes(foreign));
    assert.doesNotMatch(raw,/email|tokenVersion|accessToken|refreshToken|password|Prisma|DCHAT_|stack|https?:/i);
  }
  return {status:response.status,data};
}
const patch = (token,key,enabled)=>request(admin+"/"+key,token,{enabled});
const audit = ()=>db.auditLog.findMany({where:{tenantId,action:"admin.feature_flag.update"}});
const list = async token=>{
  const result = await request(admin,token);
  assert.equal(result.status,200);
  assert.deepEqual(result.data.flags.map(f=>f.key),keys);
  return result.data.flags;
};
const get = async token=>(await request("/feature-flags",token)).data;

test("tenant flags on disposable PostgreSQL, Redis and an isolated allowlisted API", async t=>{
  // Leave the main integration API's empty allowlist intact.
  const child = spawn(process.execPath,["apps/api/dist/main.js"],{
    windowsHide:true,env:{...process.env,PORT:"13307",DCHAT_MEDIA_PREVIEW_TENANT_IDS:tenantId},
    stdio:["ignore","pipe","pipe"],
  });
  let timeout = false;
  for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk=>{
    if (chunk.toString().includes("P2028")) timeout=true;
  });
  t.after(async ()=>{
    if (child.exitCode===null && child.signalCode===null) {
      const stopped = once(child,"exit");
      child.kill();
      await stopped;
    }
    try {
      await db.tenant.deleteMany({where:{id:{in:[tenantId,foreign]}}});
    } finally { await db.$disconnect(); }
    assert.equal(timeout,false,"P2028");
  });
  for(let n=0;n<100;n++){
    if ((await fetch(base+"/health/ready").catch(()=>null))?.ok) break;
    await delay(400);
  }
  assert.equal(child.exitCode,null);
  for(const id of [tenantId,foreign]) await db.tenant.create({data:{id,slug:id,name:"Функции "+id}});
  const passwordHash = await argon2.hash(password);
  const actor = async (role,id=tenantId)=>{
    const email = randomUUID()+"@example.test";
    const user = await db.user.create({data:{tenantId:id,email,roles:[role],displayName:role,passwordHash,status:"ACTIVE"}});
    const result = await request("/auth/login",null,{organizationSlug:id,email,password});
    assert.equal(result.status,200);
    return {user,token:result.data.tokens.accessToken};
  };
  const {user,token} = await actor("OWNER");
  const outside = await actor("ADMIN",foreign);
  const employee = await actor("EMPLOYEE");
  const defaults = {voice_messages:true,video_messages:true,message_forwarding:true,external_guests:true};

  await t.test("defaults, admin scope, effective allowlist and isolation",async()=>{
    assert.deepEqual(await get(employee.token),defaults);
    assert.deepEqual(await get(outside.token),{...defaults,voice_messages:false,video_messages:false});
    assert.ok((await list(token)).every(f=>f.scope==="tenant" && f.enabled && f.effectiveEnabled &&
      f.updatedAt===null && f.updatedBy===null && f.name && f.description));
    assert.equal((await patch(outside.token,voice,false)).status,200);
    const other = await list(outside.token);
    assert.equal(other[0].enabled,false);
    assert.equal(other[1].enabled,true);
    assert.equal(other[1].effectiveEnabled,false);
    assert.deepEqual(await get(token),defaults);
    assert.equal((await request("/feature-flags")).status,401);
  });

  await t.test("RBAC, ACTIVE state, strict key, value and tenant rejection",async()=>{
    for (const key of ["calls","external_guests%20","crm_sync","voice_messages%20","VIDEO_MESSAGES","x".repeat(90)]) {
      assert.equal((await patch(token,key,false)).status,400);
    }
    for (const body of [null,{},[],{enabled:null},{enabled:"true"},{enabled:1},{enabled:false,tenantId:foreign},
      {enabled:true,extra:1}]) assert.equal((await request(admin+"/"+voice,token,body)).status,400);
    for(const path of [admin,"/feature-flags"]) assert.equal((await request(path+"?tenantId="+foreign,token)).status,400);
    assert.equal((await patch(token,voice+"?tenantId="+foreign,false)).status,400);
    for(const role of ["EMPLOYEE","SUPPORT","SECURITY_ADMIN","CUSTOMER",null]){
      const denied = role ? (await actor(role)).token : undefined;
      assert.equal((await request(admin,denied)).status,role?403:401);
      assert.equal((await patch(denied,voice,false)).status,role?403:401);
    }
    for(const [model,id] of [[db.user,user.id],[db.tenant,tenantId]]){
      await model.update({where:{id},data:{status:"SUSPENDED"}});
      try {
        for(const path of [admin,"/feature-flags"]) assert.equal((await request(path,token)).status,401);
        assert.equal((await patch(token,voice,false)).status,401);
      } finally { await model.update({where:{id},data:{status:"ACTIVE"}}); }
    }
    assert.equal(await db.tenantFeatureFlag.count({where:{tenantId}}),0);
    assert.equal((await audit()).length,0);
  });

  await t.test("parallel independent and same-key writes, no-op, audit and session preservation",async()=>{
    const snapshot = async()=>({
      user:await db.user.findUnique({where:{id:user.id}}),
      sessions:await db.refreshToken.findMany({where:{tenantId,userId:user.id}}),
    });
    const before = await snapshot();
    assert.equal((await patch(token,voice,true)).status,200);
    assert.equal((await audit()).length,0);
    for(const result of await Promise.all([voice,video,voice].map(k=>patch(token,k,false)))) assert.equal(result.status,200);
    const state = await list(token);
    assert.deepEqual(state.map(f=>f.enabled),[false,false,true,true]);
    assert.ok(state.slice(0,2).every(f=>f.updatedBy===user.id && Date.parse(f.updatedAt)));
    await patch(token,voice,false);
    assert.deepEqual(await list(token),state);
    const rows = await audit();
    assert.deepEqual(rows.map(row=>row.resourceId).sort(),[voice,video].sort());
    for(const row of rows){
      assert.equal(row.actorId,user.id);
      assert.equal(row.resourceType,"feature_flag");
      assert.ok(row.metadata.requestId);
      assert.deepEqual(row.metadata,{key:row.resourceId,enabled:false,requestId:row.metadata.requestId});
    }
    for(const key of [voice,video]) assert.equal((await patch(token,key,true)).status,200);
    assert.deepEqual(await snapshot(),before);
  });

  const create = async()=>{
    const chat = await db.chat.create({data:{tenantId,title:randomUUID(),type:"GROUP",createdById:user.id}});
    await db.chatMember.create({data:{tenantId,userId:user.id,chatId:chat.id,role:"OWNER"}});
    return chat.id;
  };
  const source = await create(), target = await create();
  const post = (body,id=source)=>request("/chats/"+id+"/messages",token,{clientMessageId:randomUUID(),...body});
  const media = "/conversations/"+source+"/media";
  const rights = async()=> (await request(media+"/access",token)).data;
  const wav = Buffer.alloc(844);
  wav.write("RIFF");
  wav.writeUInt32LE(836, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(800, 40);
  const upload = (purpose,auth=token)=>{
    const form = new FormData();
    form.set("purpose",purpose);
    if(purpose!=="attachment") form.set("durationMs","100");
    const file = purpose==="attachment";
    form.set("file",new Blob([file?randomUUID():wav],
      {type:file?"text/plain":purpose==="voice"?"audio/wav":"video/mp4"}),file?"test.txt":"test.wav");
    return fetch(base+media,{method:"POST",headers:{authorization:"Bearer "+auth},body:form});
  };

  await t.test("recording access, upload and message commit enforce independent switches",async()=>{
    assert.deepEqual(await rights(),{voice:true,video:true});
    assert.equal((await upload("voice",employee.token)).status,403);
    const member = {tenantId,userId:user.id,chatId:source};
    await db.chatMember.updateMany({where:member,data:{canPost:false}});
    assert.deepEqual(await rights(),{voice:false,video:false});
    assert.equal((await upload("voice")).status,403);
    await db.chatMember.updateMany({where:member,data:{canPost:true}});
    const file = await upload("voice");
    const fileData = await file.json();
    assert.equal(file.status,202);
    await pollVerdict(fileData,base,token);
    const infected = Buffer.from(wav);
    fixture().copy(infected,65);
    const sample = new FormData();
    sample.set("purpose","voice");
    sample.set("durationMs","100");
    sample.set("file",new Blob([infected],{type:"audio/wav"}),"audio.wav");
    const blockedVoice=await waitScan(await fetch(base+media,{method:"POST",headers:{authorization:"Bearer "+token},body:sample}),base,token,"INFECTED");
    assert.equal((await post({kind:"VOICE",mediaId:blockedVoice})).status,400);
    assert.equal((await fetch(base+"/media/"+blockedVoice,{headers:{authorization:"Bearer "+token}})).status,404);
    const {upload:recording} = fileData;
    const voiceRow=await db.mediaObject.findUniqueOrThrow({where:{id:recording.id}});
    assert.equal(voiceRow.mimeType,"audio/wav");
    await stored(voiceRow,wav);
    await download(await fetch(base+"/media/"+recording.id,{headers:{authorization:"Bearer "+token}}),wav,"audio/wav");
    await patch(token,voice,false);
    assert.deepEqual(await rights(),{voice:false,video:true});
    assert.equal((await upload("voice")).status,403);
    const bind = {kind:"VOICE",mediaId:recording.id};
    assert.equal((await post(bind)).status,403);
    assert.equal((await upload("video-message")).status,415);
    await patch(token,voice,true);
    assert.equal((await post(bind)).status,201);
    await patch(token,video,false);
    assert.deepEqual(await rights(),{voice:true,video:false});
    assert.equal((await upload("video-message")).status,403);
    assert.equal((await post({kind:"VIDEO",mediaId:randomUUID()})).status,403);
    await patch(token,voice,false);
    const resources = (await request(media,token)).data;
    assert.deepEqual(resources.recordingAccess,{voice:false,video:false});
    assert.ok(resources.media.some(m=>m.id===recording.id));
    const binary = await fetch(base+"/media/"+recording.id,{headers:{authorization:"Bearer "+token}});
    assert.equal(binary.status,200);
    assert.deepEqual(Buffer.from(await binary.arrayBuffer()),wav);
  });

  await t.test("real MinIO video and avatar bytes, same-tenant viewer and foreign denial",async()=>{
    await patch(token,video,true);
    const auth = who => ({authorization:"Bearer "+who});
    // 16x16 VP8 frames recorded from a three-colour canvas in Chrome.
    const clip=Buffer.from("GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAIAEU2bdLlNu4tTq4QVSalmU6yBbk27i1OrhBZUrmtTrIGTTbuLU6uEH0O2dVOsgdRNu4xTq4QcU7trU6yCAe7srgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBEiYRDdGZmTYCGQ2hyb21lV0GGQ2hyb21lFlSua7yuuteBAXPFh+3rIFBDEhSDgQFV7oEBhoVWX1ZQOOCdsIEQuoEQU8CBAVWwkFWxgQFVuYECVbqBDVW7gQEfQ7Z1AQAAAAAAAQ7ngQCg6aG+gQAAAPACAJ0BKhAAEAAABwiFhYiZhIgBJBATrVAfwB/QEGpvcP7+67y/+U9jivo/8p+//5PdnjSmiX/5OAB1oaampO6BAaWfEAIAnQEqEAAQAAAHCIWFiJmEiAEkEABgawD+/7qDAKDPoa6BAHcAsQEAABAJIADAAYH/oGAHeP7/p3k//8nuzxpTRL/8nu//Ovmuo4upvUQAdaGZppfugQGlktEBAAAQCSAAwADCwX+gAEAAAPuBAKDNoayBAPQAsQEAABAJIADAAYH/oGAGEP77sCv/vxBTikqf/fiL/+WH4/qTz/5WIHWhmaaX7oEBpZLRAQAAEAkgAMAAwsF/oABAAAD7gXccU7trjbuLs4EAt4b3gQHxgdQ=","base64");
    const form=new FormData();
    form.set("purpose","video-message");
    form.set("durationMs","330");
    form.set("file",new Blob([clip],{type:"video/webm"}),"клип.webm");
    const result=await fetch(base+media,{method:"POST",headers:auth(token),body:form});
    const resultData = await result.json();
    assert.equal(result.status,202);
    await pollVerdict(resultData,base,token);
    form.set("file",new Blob([clip,fixture()],{type:"video/webm"}),"sample.webm");
    const blockedVideo=await waitScan(await fetch(base+media,{method:"POST",headers:auth(token),body:form}),base,token,"INFECTED");
    assert.equal((await post({kind:"VIDEO",mediaId:blockedVideo})).status,400);
    assert.equal((await fetch(base+"/media/"+blockedVideo,{headers:{...auth(token),range:"bytes=0-1"}})).status,404);
    const {upload:file}=resultData;
    assert.equal(file.fileName,"клип.webm");
    assert.equal((await post({kind:"VIDEO",mediaId:file.id})).status,201);
    const row=await db.mediaObject.findUniqueOrThrow({where:{id:file.id}});
    assert.equal(row.purpose,"VIDEO_MESSAGE");
    await stored(row,clip);
    const url=base+"/media/"+file.id;
    await download(await fetch(url,{headers:auth(token)}),clip,"video/webm");
    await download(await fetch(url,{headers:{...auth(token),range:"bytes=-8"}}),clip.subarray(-8),"video/webm","bytes "+(clip.length-8)+"-"+(clip.length-1)+"/"+clip.length);
    assert.equal((await fetch(url,{headers:auth(employee.token)})).status,403);
    assert.equal((await fetch(url,{headers:auth(outside.token)})).status,404);
    await patch(token,video,false);

    const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=","base64");
    const avatar=new FormData();
    avatar.set("file",new Blob([png],{type:"image/png"}),"фото.png");
    const endpoint=base+"/profile/avatar";
    await waitScan(await fetch(endpoint,{method:"POST",headers:auth(token),body:avatar}),base,token);
    const route=base+"/users/"+user.id+"/avatar";
    await download(await fetch(route,{headers:auth(employee.token)}),png,"image/png");
    assert.equal((await fetch(route,{headers:auth(outside.token)})).status,404);
    assert.equal((await fetch(route)).status,401);
    assert.ok((await fetch(endpoint,{method:"DELETE",headers:auth(token)})).ok);
  });

  await t.test("disabled forwarding denies same/cross chat text and file without side effects",async()=>{
    const attachment = await upload("attachment");
    const attachmentData = await attachment.json();
    assert.equal(attachment.status,202);
    await pollVerdict(attachmentData,base,token);
    const file = attachmentData.upload;
    const sent = await post({kind:"FILE",mediaId:file.id});
    const text = await post({text:randomUUID()});
    assert.equal(sent.status,201);
    assert.equal(text.status,201);
    await patch(token,forward,false);
    assert.equal((await get(employee.token)).message_forwarding,false);
    const counts = ()=>Promise.all([db.message,db.mediaObject,db.auditLog,db.outboxEvent].map(table=>table.count({where:{tenantId}})));
    const before = await counts();
    for(const id of [source,target]) for(const forwardedFromMessageId of [sent.data.id,text.data.id,randomUUID()]){
      const denied = await post({forwardedFromMessageId,copyMedia:true},id);
      assert.equal(denied.status,403);
      assert.equal(denied.data.code,"FEATURE_DISABLED");
    }
    assert.deepEqual(await counts(),before);
    assert.equal((await post({text:randomUUID(),replyToMessageId:text.data.id})).status,201);
    assert.equal((await post({text:randomUUID()})).status,201);
    await patch(token,forward,true);
    assert.equal((await post({forwardedFromMessageId:text.data.id},target)).status,201);
    assert.equal((await post({forwardedFromMessageId:sent.data.id,copyMedia:true},target)).status,201);
  });
});
