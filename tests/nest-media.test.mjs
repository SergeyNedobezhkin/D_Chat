import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const { receiveUpload, recordingAccess } = await load("receive-upload");
const { verifyContent } = await load("content");

async function temporaryPath(t) {
  const dir = await mkdtemp(join(tmpdir(), "dchat-upload-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "upload");
}

test("recording permissions require an exact listed tenant even with default switches", () => {
  const tenant = randomUUID();
  const values = {};
  const config = { get: (name, fallback) => values[name] ?? fallback };
  const denied = { voice: false, video: false };
  assert.deepEqual(recordingAccess(config, tenant), denied);
  values.DCHAT_MEDIA_PREVIEW_TENANT_IDS = " , " + randomUUID() + ", " + tenant + " ";
  assert.deepEqual(recordingAccess(config, randomUUID()), denied);
  assert.deepEqual(recordingAccess(config, tenant), { voice: true, video: true });
  values.DCHAT_VIDEO_MESSAGES_ENABLED = false;
  assert.deepEqual(recordingAccess(config, tenant), { voice: true, video: false });
  values.DCHAT_VOICE_MESSAGES_ENABLED = false;
  assert.deepEqual(recordingAccess(config, tenant), denied);
});

const boundary = "test-" + randomUUID();
const field = "--" + boundary + '\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nvoice\r\n';
const start = "--" + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n';
const end = "\r\n--" + boundary + "--\r\n";
const access = { voice: true, video: true };
function request(chunks) {
  const raw = Readable.from(chunks, { objectMode: false });
  raw.headers = { "content-type": "multipart/form-data; boundary=" + boundary };
  return raw;
}
test("voice accepts exactly 25 MiB, stops oversized chunked input before the tail", async t => {
  const chunk = Buffer.alloc(64 * 1024, 42);
  const chunks = Array(400).fill(chunk);
  const accepted = await receiveUpload(request([field, start, ...chunks, end]), await temporaryPath(t), access);
  assert.equal(accepted.size, 25 * 1024 * 1024);
  let emitted = 0;
  function* longer() {
    yield field + start;
    for (; emitted < 800; emitted++) yield chunk;
    yield end;
  }
  const raw = request(longer());
  await assert.rejects(receiveUpload(raw, await temporaryPath(t), access), { status: 413 });
  assert.ok(emitted < 420, "must stop reading immediately after exceeding the limit");
  raw.destroy();
});
test("duplicate purpose, late purpose and incomplete multipart never yield a file", async t => {
  for (const body of [field + field + start + "x" + end, start + "x\r\n" + field + end, start + "x"]) {
    await assert.rejects(receiveUpload(request([body]), await temporaryPath(t), access), { status: 400 });
  }
});
test("check actual audio tracks and reject mismatched containers and binary text", async t => {
  const path = await temporaryPath(t);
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
  await writeFile(path, wav);
  await verifyContent(path, "voice", "audio/wav");
  await assert.rejects(verifyContent(path, "video-message", "video/mp4"), { status: 415 });
  await assert.rejects(verifyContent(path, "attachment", "text/plain"), { status: 415 });
  await writeFile(path, "Имя,значение\n" + randomUUID() + ",42");
  await verifyContent(path, "attachment", "text/csv");
  await assert.rejects(verifyContent(path, "attachment", "application/pdf"), { status: 415 });
});
