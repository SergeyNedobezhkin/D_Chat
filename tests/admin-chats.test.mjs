import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { AdminChatsController } from "../apps/api/dist/admin-chats.controller.js";
import { encodeCursor } from "../apps/api/dist/modules/chat/chat-cursor.js";

const tenantId=randomUUID(), principal={tenantId};
const path="/api/v1/admin/chats";
const request=(query="",headers={})=>({url:path+"?"+query,headers});
const now=new Date();
const row={id:randomUUID(),title:null,type:"DIRECT",scope:"INTERNAL",createdAt:now,updatedAt:now};
const cursor=encodeCursor("admin-chat",now,row.id);

test("admin chats allow only typed filters and canonical list cursors, without a body",async()=>{
  assert.deepEqual(Reflect.getMetadata("dchat:roles",AdminChatsController),["OWNER","ADMIN"]);
  const api=new AdminChatsController({});
  for(const query of ["limit=","limit=0","limit=101","limit=1.5","limit=1e1","limit=2&limit=2",
    "type=group","scope=external","q=x&q=y","q="+"a".repeat(101),"q=%00","tenantId=x","roomType=x",
    "cursor=","cursor=abc","cursor="+encodeCursor("admin-chat",now,[row.id]),"cursor="+cursor+"=","cursor="+"x".repeat(513),
    ...["chat","message","report","audit","user"].map(kind=>"cursor="+encodeCursor(kind,now,row.id))]){
    await assert.rejects(api.get(principal,request(query)),e=>e.getStatus()===400,query);
  }
  for(const headers of [{"content-length":"2"},{"transfer-encoding":"chunked"}]){
    await assert.rejects(api.get(principal,request("",headers)),e=>e.getStatus()===400);
  }
  await assert.rejects(api.get(principal,{...request(),body:{}}),e=>e.getStatus()===400);
});

test("bounded page, two aggregate queries on visible IDs and exact projection",async()=>{
  const where={tenantId,chatId:{in:[row.id]}};
  const calls=[];
  const api=new AdminChatsController({
    chat:{findMany:async args=>{calls.push(args);return [{...row,avatarUrl:"private"},{...row,id:randomUUID()}];}},
    chatMember:{groupBy:async args=>{calls.push(args);return [{chatId:row.id,_count:{_all:2}}];}},
    message:{groupBy:async args=>{calls.push(args);return [{chatId:row.id,_count:{_all:3},_max:{createdAt:now}}];}},
  });
  const page=await api.get(principal,request("limit=1&cursor="+cursor));
  assert.deepEqual(page,{chats:[{...row,createdAt:now.toISOString(),updatedAt:now.toISOString(),
    lastMessageAt:now.toISOString(),memberCount:2,messageCount:3}],cursor});
  assert.equal(calls.length,3);
  assert.equal(calls[0].take,2);
  assert.deepEqual(calls[0].orderBy,[{createdAt:"desc"},{id:"desc"}]);
  assert.deepEqual(calls[0].where,{tenantId,OR:[{createdAt:{lt:now}},{createdAt:now,id:{lt:row.id}}]});
  assert.deepEqual(Object.keys(calls[0].select).sort(),Object.keys(row).sort());
  assert.deepEqual(calls[1].where,where);
  assert.deepEqual(calls[2],{where,by:["chatId"],_count:{_all:true},_max:{createdAt:true}});
});

test("empty catalog defaults to 30 and database errors are private",async()=>{
  let args;
  const api=new AdminChatsController({chat:{findMany:async input=>{args=input;return [];}}});
  assert.deepEqual(await api.get(principal,request("q=+")),{chats:[],cursor:null});
  assert.deepEqual(args.where,{tenantId});
  assert.equal(args.take,31);
  const bad=new AdminChatsController({chat:{findMany:async()=>{throw Error("SQL secret");}}});
  await assert.rejects(bad.get(principal,request()),e=>e.getStatus()===500&&!JSON.stringify(e).includes("secret"));
});

test("catalog UI uses controlled filters, pagination, cancellation and no mutation controls",()=>{
  const source=readFileSync(new URL("../app/admin/AdminChats.tsx",import.meta.url),"utf8");
  for(const term of ["Без названия","Загрузить ещё","Сбросить","Повторить","Обновить","signal.aborted","abort()","new Map"]) {
    assert.ok(source.includes(term),term);
  }
  assert.doesNotMatch(source,/PATCH|DELETE|roomType|securityLevel/);
});
