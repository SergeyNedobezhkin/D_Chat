import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("cloud profile exposes only the TLS ingress and fails closed on secrets", async () => {
  const [base, cloud, cloudEnv, caddyfile] = await Promise.all([
    source("docker-compose.yml"),
    source("docker-compose.cloud.yml"),
    source(".env.cloud.example"),
    source("ops/Caddyfile"),
  ]);

  for (const key of [
    "POSTGRES_PASSWORD",
    "REDIS_PASSWORD",
    "MINIO_ROOT_PASSWORD",
    "JWT_ACCESS_SECRET",
    "DCHAT_AUTH_SECRET",
  ]) {
    assert.match(base, new RegExp(`\\$\\{${key}:\\?`));
    assert.match(cloudEnv, new RegExp(`^${key}=$`, "m"));
  }

  assert.match(cloud, /"80:80"/);
  assert.match(cloud, /"443:443"/);
  assert.match(cloud, /DCHAT_SECURE_COOKIES:\s*"true"/);
  assert.match(cloud, /DCHAT_TRUST_PROXY_HEADERS:\s*enabled/);
  assert.match(cloud, /DCHAT_TRUST_SITES_IDENTITY:\s*disabled/);
  assert.match(cloud, /DCHAT_DEMO_BOOTSTRAP:\s*disabled/);
  assert.match(cloud, /DCHAT_REGISTRATION_TENANT_ID/);
  assert.match(
    cloudEnv,
    /^DCHAT_REGISTRATION_TENANT_ID=tenant-dchat-primary$/m,
  );
  assert.match(cloudEnv, /^DCHAT_BOOTSTRAP_OWNER_EMAIL=/m);
  assert.match(cloudEnv, /^DCHAT_BOOTSTRAP_OWNER_PASSWORD=$/m);
  assert.match(cloud, /cap_add:\s*[\s\S]*NET_BIND_SERVICE/);
  assert.match(caddyfile, /reverse_proxy @enterprise_api api:3001/);
  assert.match(caddyfile, /reverse_proxy web:3000/);
  assert.match(
    caddyfile,
    /@internal_scheduled path \/__dchat_internal_scheduled \/__scheduled/,
  );
  assert.match(caddyfile, /respond @internal_scheduled 404/);
  assert.match(caddyfile, /camera=\(self\), microphone=\(self\)/);
});

test("media persistence and cloud deployment documentation are wired", async () => {
  const [hosting, worker, docs] = await Promise.all([
    source(".openai/hosting.json"),
    source("worker/index.ts"),
    source("docs/timeweb-cloud.md"),
  ]);
  const hostingConfig = JSON.parse(hosting);

  assert.equal(hostingConfig.d1, "DB");
  assert.equal(hostingConfig.r2, "MEDIA");
  assert.match(worker, /media-src 'self' blob:/);
  assert.match(worker, /camera=\(self\), microphone=\(self\)/);
  assert.match(
    docs,
    /https:\/\/chat\.example\.com\/api\/auth\/oauth\/google\/callback/,
  );
  assert.match(docs, /docker-compose\.cloud\.yml/);
  assert.match(docs, /single-node/i);
});
