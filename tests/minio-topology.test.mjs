import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("both CI consumers and integration Compose isolate MinIO from mail", async () => {
  const read = (path) =>
    readFile(new URL("../" + path, import.meta.url), "utf8");
  const ci = await read(".github/workflows/ci.yml");
  const compose = await read("apps/api/test/docker-compose.integration.yml");
  for (const [source, count] of [
    [ci, 2],
    [compose, 1],
  ]) {
    assert.equal(
      source.match(/DCHAT_S3_ENDPOINT: http:\/\/127\.0\.0\.1:19001/g)?.length,
      count,
    );
    assert.doesNotMatch(source, /DCHAT_S3_ENDPOINT: .*3025/);
    assert.match(source, /DCHAT_MAIL_API_URL: .*3025\/emails/);
    assert.match(source, /minio-harness\.mjs/);
  }
  assert.doesNotMatch(
    await read("apps/api/test/mail-capture.mjs"),
    /\/objects|x-amz-|dchat-test\/tenants/,
  );
});
