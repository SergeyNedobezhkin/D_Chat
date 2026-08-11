import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { createLibSqlProxy } from "../docker/libsql-proxy.mjs";

const listen = (server) =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });

const close = (server) =>
  new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );

test("libSQL transport proxy fixes its upstream and protects the database token", async () => {
  let received;
  const upstream = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      received = {
        authorization: request.headers.authorization,
        body: Buffer.concat(chunks).toString("utf8"),
        url: request.url,
      };
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"ok":true}');
    });
  });
  const upstreamPort = await listen(upstream);
  const proxy = createLibSqlProxy({
    upstreamUrl: `http://127.0.0.1:${upstreamPort}/database`,
    authToken: "server-owned-token",
  });
  const proxyPort = await listen(proxy);

  try {
    const response = await fetch(
      `http://127.0.0.1:${proxyPort}/v2/pipeline?batch=1`,
      {
        method: "POST",
        headers: { authorization: "Bearer attacker-token" },
        body: '{"requests":[]}',
      },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(received.authorization, "Bearer server-owned-token");
    assert.equal(received.url, "/database/v2/pipeline?batch=1");
    assert.equal(received.body, '{"requests":[]}');
  } finally {
    await close(proxy);
    await close(upstream);
  }
});
