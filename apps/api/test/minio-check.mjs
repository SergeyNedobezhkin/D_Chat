import { PutObjectCommand, DeleteObjectCommand, DeleteBucketCommand } from "@aws-sdk/client-s3";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  S3Client,
  CreateBucketCommand,
  HeadBucketCommand,
  GetObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";

// Never inherit a developer's S3 endpoint, credentials or bucket.
export const compose = process.env.DCHAT_TEST_COMPOSE === "1";
export const direct = compose
  ? "http://test-minio:9000"
  : "http://127.0.0.1:19000";
const host = compose ? "api" : "127.0.0.1";
const Bucket = "dchat-test";
const s3 = new S3Client({
  region: "us-east-1",
  endpoint: direct,
  forcePathStyle: true,
  maxAttempts: 1,
  credentials: {
    accessKeyId: "test-only",
    secretAccessKey: "test-only-secret",
  },
});
const send = (command) =>
  s3.send(command, { abortSignal: AbortSignal.timeout(6000) });
export const hash = (data) => createHash("sha256").update(data).digest("hex");

export async function until(description, check, ms = 10000) {
  const end = Date.now() + ms;
  do {
    if (await check()) return;
    await delay(150);
  } while (Date.now() < end);
  throw Error("Timeout waiting for " + description);
}

export async function keys() {
  const page = await send(new ListObjectsV2Command({ Bucket }));
  assert.ok(!page.IsTruncated);
  return (page.Contents ?? []).map((item) => item.Key);
}

export async function waitScan(response, base, token, expected = "CLEAN") {
  assert.equal(response.status, 202);
  return pollVerdict(await response.json(), base, token, expected);
}

export async function pollVerdict({upload, requestId}, base, token, expected = "CLEAN") {
  assert.ok(requestId && upload.id);
  assert.equal(upload.scanStatus, "PENDING");
  assert.equal(upload.url, undefined);
  const mediaId = upload.id;
  await until("scan " + expected, async () => {
    const res = await fetch(base + "/media/" + mediaId + "/scan-status", {
      headers: { authorization: "Bearer " + token }, signal: AbortSignal.timeout(3000),
    });
    assert.equal(res.status, 200);
    const status = await res.json();
    if (status.scanStatus === "PENDING") return false;
    assert.deepEqual(status, { mediaId, scanStatus: expected, terminal: true });
    return true;
  }, 45000);
  return mediaId;
}

export const fixture = () => Buffer.from(["X5O!P%@AP[4\\PZX54(P^)7CC)7}$","EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"].join(""));

export async function seedStorage(t, rows, body) {
  await provision();
  t.after(async () => {
    for (const row of rows) await send(new DeleteObjectCommand({ Bucket, Key: row.objectKey }));
    await send(new DeleteBucketCommand({ Bucket }));
  });
  for (const row of rows) await send(new PutObjectCommand({
    Bucket, Key: row.objectKey, Body: body, ContentType: row.mimeType,
  }));
}

export async function provision() {
  await until(
    "MinIO ready",
    async () =>
      (
        await fetch(direct + "/minio/health/ready", {
          signal: AbortSignal.timeout(1200),
        }).catch(() => null)
      )?.ok,
    30000,
  );
  await send(new CreateBucketCommand({ Bucket }));
  await send(new HeadBucketCommand({ Bucket }));
  assert.deepEqual(await keys(), []);
  const url = direct + "/" + Bucket;
  for (const [path, method] of [
    ["?list-type=2", "GET"],
    ["/anonymous", "PUT"],
  ]) {
    const response = await fetch(url + path, {
      method,
      signal: AbortSignal.timeout(4000),
    });
    assert.equal(response.status, 403);
    assert.match(await response.text(), /AccessDenied/);
  }
  console.log("MinIO ready, fresh private bucket, anonymous list/write denied");
}

export function sameBytes(actual, expected) {
  assert.equal(actual.length, expected.length);
  assert.equal(hash(actual), hash(expected));
  assert.deepEqual(actual, expected);
}

export async function stored(row, bytes) {
  const result = await send(
    new GetObjectCommand({ Bucket, Key: row.objectKey }),
  );
  assert.equal(result.ContentLength, bytes.length);
  assert.equal(row.size, bytes.length);
  assert.equal(result.ContentType, row.mimeType);
  sameBytes(Buffer.from(await result.Body.transformToByteArray()), bytes);
  const anonymous = await fetch(direct + "/" + Bucket + "/" + row.objectKey, {
    signal: AbortSignal.timeout(4000),
  });
  assert.equal(anonymous.status, 403);
  assert.match(await anonymous.text(), /AccessDenied/);
}

export async function download(response, bytes, mime, range) {
  assert.equal(response.status, range ? 206 : 200);
  assert.equal(response.headers.get("content-type")?.split(";")[0], mime);
  assert.equal(response.headers.get("content-length"), String(bytes.length));
  assert.equal(response.headers.get("content-range"), range ?? null);
  sameBytes(Buffer.from(await response.arrayBuffer()), bytes);
}

export async function control(action) {
  const response = await fetch("http://" + host + ":19002/" + action, {
    method: "POST",
    headers: { "x-dchat-test": "minio-lifecycle" },
    signal: AbortSignal.timeout(30000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

export async function cleaned(db, key) {
  await until(
    "physical removal and cleanup acknowledgement",
    async () => {
      const task = await db.mediaCleanup.findUnique({
        where: { objectKey: key },
      });
      return !task && !(await keys()).includes(key);
    },
    95000,
  );
}
