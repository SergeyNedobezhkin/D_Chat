import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { CreateChatDto } from "../apps/api/dist/modules/chat/dto/chat.dto.js";
import { ChatService } from "../apps/api/dist/modules/chat/chat.service.js";

test("CLIENT accepts server-owned scope only",async()=>{
  const input={title:"Клиент Ω",clientNonce:randomUUID(),type:"CLIENT",memberIds:[randomUUID()]};
  for(const extra of [{},{scope:"INTERNAL"},{scope:"EXTERNAL"},{type:"client"},{memberIds:["bad"]}]){
    const errors=await validate(plainToInstance(CreateChatDto,{...input,...extra}),{whitelist:true,forbidNonWhitelisted:true});
    assert.equal(errors.length===0,!Object.keys(extra).length);
  }
});

test("customer membership requires GUEST in CLIENT/EXTERNAL, even with malformed data",async()=>{
  const principal={roles:["CUSTOMER"],tenantId:randomUUID(),userId:randomUUID()};
  for(const type of ["CLIENT","GROUP"]) for(const scope of ["EXTERNAL","INTERNAL"])
    for(const role of ["GUEST","OWNER","MEMBER","ADMIN"]){
      const tenantId=principal.tenantId;
      const row={tenantId,role,chat:{type,scope,tenantId}};
      const db={chatMember:{findUnique:async()=>row}};
      const result=ChatService.prototype.assertMember(principal,randomUUID(),db);
      if(role==="GUEST"&&type==="CLIENT"&&scope==="EXTERNAL") assert.equal(await result,row);
      else await assert.rejects(result,{status:403});
    }
});
test("invitation projection is target-derived and strips storage fields",async()=>{
  const {InvitationService}=await import("../apps/api/dist/auth/invitation.service.js");
  const source={id:randomUUID(),email:"example@example.test",displayName:null,chatId:randomUUID(),
    status:"PENDING",expiresAt:new Date(),createdAt:new Date(),tokenHash:"never",tenantId:randomUUID()};
  for(const [type,scope,role] of [["GROUP","INTERNAL","EMPLOYEE"],["CLIENT","EXTERNAL","CUSTOMER"]]){
    const view=InvitationService.prototype.view({...source,chat:{type,scope}});
    assert.equal(view.role,role);
    assert.deepEqual(Object.keys(view).sort(),["acceptedAt","chatId","createdAt","displayName","email","expiresAt","id","revokedAt","role","status"]);
  }
});
test("preview does not put external accounts in persistent broadcast rooms",async()=>{
  const {ChatGateway}=await import("../apps/api/dist/realtime/chat.gateway.js");
  const payload={type:"access",sub:randomUUID(),tid:randomUUID(),sid:randomUUID(),exp:2000000000,ver:1};
  const socket={handshake:{auth:{token:"fixture"},headers:{}}};
  for(const roles of [["CUSTOMER"],["OWNER","CUSTOMER"],["EMPLOYEE"]]){
    const gateway={config:{getOrThrow:()=>"fixture"},jwt:{verifyAsync:async()=>payload},
      prisma:{user:{findFirst:async()=>({roles,id:payload.sub,tenantId:payload.tid,tokenVersion:1})}}};
    const result=ChatGateway.prototype.authenticate.call(gateway,socket);
    if(roles.includes("CUSTOMER")) await assert.rejects(result,{status:401});
    else assert.equal((await result).principal.userId,payload.sub);
  }
});
