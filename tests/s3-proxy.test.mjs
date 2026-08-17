import assert from "node:assert/strict";
import test from "node:test";
import { createS3Proxy } from "../docker/s3-proxy.mjs";

const listen = (server) =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });

const close = (server) =>
  new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );

test("S3 transport proxy preserves signed requests and fixes the upstream", async () => {
  let received;
  const proxy = createS3Proxy({
    upstreamUrl: "https://s3.example.test/api",
    bucket: "private-media",
    fetchImpl: async (url, init) => {
      received = {
        authorization: init.headers.get("authorization"),
        body: Buffer.from(init.body).toString("utf8"),
        url: url.toString(),
      };
      return new Response("stored", {
        status: 201,
        headers: { etag: '"abc"' },
      });
    },
  });
  const port = await listen(proxy);

  try {
    const response = await fetch(
      `http://127.0.0.1:${port}/private-media/avatars/user.png?version=1`,
      {
        method: "PUT",
        headers: { authorization: "AWS4-HMAC-SHA256 signed-request" },
        body: "avatar-bytes",
      },
    );
    assert.equal(response.status, 201);
    assert.equal(await response.text(), "stored");
    assert.deepEqual(received, {
      authorization: "AWS4-HMAC-SHA256 signed-request",
      body: "avatar-bytes",
      url: "https://s3.example.test/api/private-media/avatars/user.png?version=1",
    });

    const rejected = await fetch(
      `http://127.0.0.1:${port}/another-bucket/object`,
    );
    assert.equal(rejected.status, 502);
  } finally {
    await close(proxy);
  }
});

test("S3 transport proxy keeps a single slash for root S3 endpoints", async () => {
  let receivedUrl = "";
  const proxy = createS3Proxy({
    upstreamUrl: "https://s3.example.test",
    bucket: "private-media",
    fetchImpl: async (url) => {
      receivedUrl = url.toString();
      return new Response(null, { status: 204 });
    },
  });
  const port = await listen(proxy);

  try {
    const response = await fetch(
      `http://127.0.0.1:${port}/private-media/avatars/user.png?version=1`,
      { method: "PUT", body: "avatar-bytes" },
    );
    assert.equal(response.status, 204);
    assert.equal(
      receivedUrl,
      "https://s3.example.test/private-media/avatars/user.png?version=1",
    );
    assert.doesNotMatch(new URL(receivedUrl).pathname, /^\/\//u);
  } finally {
    await close(proxy);
  }
});
