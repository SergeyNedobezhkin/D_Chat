import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import test from "node:test";

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

async function healthRoute({ ready = 1, failure = false } = {}) {
  const exports = {};
  const code = ts.transpileModule(await source("app/api/health/route.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const deps = {
    "@/db": { getD1Binding: () => ({ prepare: () => ({ first: async () => ({ ready }) }) }) },
    "@/lib/server/schema-init": { ensureD1Schema: async () => { if (failure) throw new Error("private database credential"); } },
  };
  runInNewContext(code, { exports, Response, require: (name) => { assert.ok(name in deps); return deps[name]; } });
  return exports.GET();
}

test("container readiness checks database and fails closed without leaking internals", async () => {
  const ok = await healthRoute();
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  assert.deepEqual(await ok.json(), { status: "ok" });
  for (const options of [{ failure: true }, { ready: 0 }]) {
    const unavailable = await healthRoute(options);
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), { status: "unavailable" });
  }
});

test("Docker health probe checks HTTP status and JSON rather than process existence", async () => {
  let status = 200;
  let body = '{"status":"ok"}';
  const server = createServer((request, response) => {
    assert.equal(request.url, "/api/health");
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = String(server.address().port);
  const probe = (runtimePort = port) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../docker/healthcheck.mjs", import.meta.url))], {
      env: { ...process.env, PORT: runtimePort }, stdio: "ignore", windowsHide: true,
    });
    child.on("error", reject);
    child.on("exit", resolve);
  });
  try {
    assert.equal(await probe(), 0);
    status = 503;
    assert.equal(await probe(), 1);
    status = 200; body = '{"status":"unavailable"}';
    assert.equal(await probe(), 1);
    body = "not json";
    assert.equal(await probe(), 1);
    assert.equal(await probe("invalid"), 1);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("standalone compose is persistent, loopback-only and independent of enterprise services", async () => {
  const local = await source("docker-compose.local.yml");
  assert.match(local, /image: dchat:local/);
  assert.match(local, /127\.0\.0\.1:\$\{DCHAT_LOCAL_PORT:-3210\}:3000/);
  assert.match(local, /dchat-web-state:\/data\/wrangler/);
  assert.match(local, /name: \$\{DCHAT_LOCAL_VOLUME:-d-chat_dchat-web-state\}/);
  const scripts = JSON.parse(await source("package.json")).scripts;
  for (const name of ["docker:build", "docker:up", "docker:down", "docker:logs"]) {
    assert.match(scripts[name], /^docker compose -p d-chat -f docker-compose.local.yml /);
  }
  assert.match(local, /restart: unless-stopped/);
  assert.match(local, /read_only: true/);
  assert.match(local, /no-new-privileges:true/);
  assert.match(local, /DCHAT_AUTH_SECRET:\s*\$\{DCHAT_AUTH_SECRET:\?/);
  assert.match(local, /DCHAT_LIBSQL_URL: ""/);
  assert.match(local, /DCHAT_S3_ENDPOINT: ""/);
  assert.doesNotMatch(local, /^  (postgres|redis|minio|coturn|api):/m);
  assert.match(await source(".dockerignore"), /^outputs$/m);
  for (const file of ["Dockerfile", "Dockerfile.web"]) {
    const content = await source(file);
    assert.match(content, /USER node/);
    assert.match(content, /HEALTHCHECK.*start-period=60s/);
    assert.match(content, /CMD \["node", "\/usr\/local\/lib\/dchat\/healthcheck.mjs"\]/);
    assert.doesNotMatch(content, /kill -0 1/);
  }
});
