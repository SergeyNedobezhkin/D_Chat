// Test-only parent. The fault proxy preserves signed Host, path and streaming
// body. It can delay a real acknowledgement but never stores or serves bytes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { compose, direct, provision, until } from "./minio-check.mjs";

assert.equal(process.env.DCHAT_S3_ENDPOINT, "http://127.0.0.1:19001");
assert.equal(process.env.DCHAT_S3_BUCKET, "dchat-test");
await provision();
let mode = "normal",
  release,
  child,
  stopping = false;
const target = new URL(direct);
const proxy = createServer((req, res) => {
  const method = req.method;
  if (
    (mode === "deny-delete" && method === "DELETE") ||
    (mode === "deny-put" && method === "PUT")
  ) {
    req.resume();
    res.writeHead(503).end();
    return;
  }
  // Keep the old streaming SHA-256 assertion as well as MinIO's own signature verification.
  const digest =
    method === "PUT" && !req.headers["x-amz-copy-source"]
      ? createHash("sha256")
      : null;
  if (digest) req.on("data", (chunk) => digest.update(chunk));
  const upstream = request(
    {
      hostname: target.hostname,
      port: target.port,
      method,
      path: req.url,
      headers: req.headers,
    },
    async (reply) => {
      if (
        reply.statusCode === 200 &&
        digest &&
        digest.digest("hex") !== req.headers["x-amz-content-sha256"]
      ) {
        reply.resume();
        res.writeHead(400).end();
        return;
      }
      if (mode === "hold" && method === "PUT" && reply.statusCode === 200) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 10000);
          release = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        release = undefined;
      }
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    },
  );
  upstream.on("error", () =>
    res.headersSent ? res.destroy() : res.writeHead(502).end(),
  );
  upstream.setTimeout(15000, () => upstream.destroy());
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
});
function start() {
  const proc = fork("apps/api/dist/main.js", [], {
    windowsHide: true,
    execArgv: compose
      ? []
      : ["push", "google", "github"].flatMap((name) => [
          "--import",
          "./apps/api/test/" + name + "-mock.mjs",
        ]),
  });
  child = proc;
  proc.once("exit", () => {
    if (child === proc) process.exit(1);
  });
}
async function stop() {
  const proc = child;
  child = undefined;
  if (!proc) return;
  const exited = once(proc, "exit", { signal: AbortSignal.timeout(7000) });
  proc.kill();
  await exited.catch(() => proc.kill("SIGKILL"));
}
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await stop();
  process.exit(0);
}
const controls = createServer(async (req, res) => {
  if (
    req.method !== "POST" ||
    req.headers["x-dchat-test"] !== "minio-lifecycle"
  )
    return res.writeHead(403).end();
  const action = req.url.slice(1);
  try {
    if (["hold", "normal", "deny-delete", "deny-put"].includes(action)) {
      mode = action;
      if (mode !== "hold") release?.();
    } else if (action === "restart") {
      await stop();
      if (stopping) throw Error();
      start();
      await until(
        "restarted API",
        async () =>
          (
            await fetch(
              "http://127.0.0.1:" +
                (process.env.PORT || 3001) +
                "/api/v1/health/ready",
              { signal: AbortSignal.timeout(1000) },
            ).catch(() => null)
          )?.ok,
        20000,
      );
    } else if (action === "shutdown") {
      res.on("finish", shutdown);
    } else if (action !== "state") return res.writeHead(404).end();
    res.end(JSON.stringify({ pending: !!release, pid: child?.pid }));
  } catch {
    res.writeHead(500).end();
  }
});
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
await Promise.all([
  once(proxy.listen(19001, "127.0.0.1"), "listening"),
  once(controls.listen(19002, compose ? "0.0.0.0" : "127.0.0.1"), "listening"),
]);
start();
