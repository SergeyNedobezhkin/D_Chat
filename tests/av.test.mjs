import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import test from "node:test";
import ts from "typescript";

async function load(name) {
  const url = new URL("../apps/api/src/modules/media/" + name + ".ts", import.meta.url);
  const { outputText } = ts.transpileModule(await readFile(url, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const result = {};
  new Function("require", "exports", outputText)(createRequire(url), result);
  return result;
}
const { verdict, signatureVersion, isReadable, inspect } = await load("clam");

test("only complete bounded AV replies and trusted signature versions", () => {
  assert.equal(verdict("stream: OK\0"),"CLEAN");
  assert.equal(verdict("stream: Sample FOUND\0"),"INFECTED");
  for (const raw of ["", "OK", "stream: OK", "stream: OK\0x","stream: OK\0\0","unknown","stream: ERROR\0"])
    assert.throws(()=>verdict(raw),/^Error: AV unavailable$/);
  for (const version of ["", "ClamAV 1.5.5/28209/Sun Dec 13 2026\0","ClamAV 1.5.4/28210/Sun Dec 13 2026\0"])
    assert.throws(()=>signatureVersion(version));
});

test("lifecycle and AV verdict are independent and staged copies stay private", () => {
  for (const status of ["AVAILABLE","DELETED"])
    for(const scanStatus of ["PENDING","INFECTED","SCAN_FAILED","CLEAN",undefined])
      for(const copyUntil of [null,new Date()])
        assert.equal(isReadable({status,scanStatus,copyUntil}),status==="AVAILABLE" && scanStatus==="CLEAN" && !copyUntil);
});

test("scanner checks byte limits and aborts streams before connection", async () => {
  for (const [purpose,mb] of Object.entries({VOICE:25,AVATAR:5,ATTACHMENT:100,VIDEO_MESSAGE:100})) {
    for(const size of [0,mb*1048576+1,1]) {
      const body=Readable.from([]);
      await assert.rejects(inspect({purpose,size},body,size===1?AbortSignal.abort():AbortSignal.timeout(100)),/AV unavailable/);
      assert.ok(body.destroyed);
    }
  }
});
