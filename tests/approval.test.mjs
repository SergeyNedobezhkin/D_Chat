import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import ts from "typescript";
import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";

async function load(name) {
  const url = new URL("../apps/api/src/auth/"+name+".ts",import.meta.url);
  const source = await readFile(url,"utf8");
  const {outputText} = ts.transpileModule(source,{compilerOptions:{
    experimentalDecorators:true, emitDecoratorMetadata:true,
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022,
  }});
  const result = {};
  new Function("require","exports",outputText)(createRequire(url),result);
  return result;
}

const validate = (dto, body) => validateSync(plainToInstance(dto,body,{enableImplicitConversion:true}),
  {whitelist:true,forbidNonWhitelisted:true}).length;
test("approval filter accepts only the pending queue and supports paging",async()=>{
  const {ListAdminUsersQueryDto:Dto} = await load("dto/list-admin-users.dto");
  assert.equal(validate(Dto,{approval:"pending",limit:"1",q:"name"}),0);
  assert.equal(validate(Dto,{status:"INVITED"}),0);
  for (const approval of ["","true","local",["pending"],"PENDING"]) assert.ok(validate(Dto,{approval}));
  assert.ok(validate(Dto,{approval:"pending",limit:101}));
});
test("approval command is explicit and bounded",async()=>{
  const {UpdateAdminUserDto:Dto} = await load("dto/update-admin-user.dto");
  assert.equal(validate(Dto,{approve:"oauth"}),0);
  for (const approve of [null,true,1,"",["oauth"],"local"]) assert.ok(validate(Dto,{approve}));
  assert.ok(validate(Dto,{approve:"oauth",tenantId:"other"}));
  assert.ok(validate(Dto,{status:null}));
  assert.ok(validate(Dto,{roles:null}));
});
test("only supported pending providers are projected without subject",async()=>{
  const {approvalView} = await load("approval");
  const identities = [
    {provider:"github",subject:"secret",activatedAt:null},
    {provider:"google",subject:"private",activatedAt:null},
    {provider:"other",activatedAt:null},
  ];
  assert.deepEqual(approvalView(identities),{eligible:true,providers:["github","google"]});
  assert.equal(approvalView([{provider:"google",activatedAt:new Date()}]),undefined);
  assert.equal(approvalView([]),undefined);
});
test("local, stale, mixed or indirect approval cannot become a restore",async()=>{
  const {approvalDecision} = await load("approval");
  const command = {approve:"oauth"};
  const pending = {eligible:true,providers:["google"]};
  for (const status of ["ACTIVE","REVOKED","SUSPENDED"]) {
    assert.equal(approvalDecision(status,command,pending),"deny");
    assert.equal(approvalDecision(status,{status:"ACTIVE"}),"ordinary");
  }
  for(const status of ["ACTIVE","SUSPENDED","REVOKED"])
    assert.equal(approvalDecision("INVITED",{status}),"deny");
  assert.equal(approvalDecision("INVITED",command),"deny");
  assert.equal(approvalDecision("INVITED",{...command,roles:["OWNER"]},pending),"deny");
  assert.equal(approvalDecision("INVITED",{...command,status:"ACTIVE"},pending),"deny");
  assert.equal(approvalDecision("INVITED",{status:"ACTIVE",roles:["OWNER"]},pending),"deny");
  assert.equal(approvalDecision("INVITED",{status:"ACTIVE"},pending),"approve");
  assert.equal(approvalDecision("INVITED",command,pending),"approve");
});
test("approval audit context never copies a raw identity",async()=>{
  const {approvalView} = await load("approval");
  const view = approvalView([{activatedAt:null,provider:"github",subject:"private",email:"secret"}]);
  assert.deepEqual(Object.keys(view).sort(),["eligible","providers"]);
  assert.doesNotMatch(JSON.stringify(view),/subject|email|private|secret/);
});
