import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pbkdf2Sync } from "node:crypto";
import test from "node:test";
import { findLocalDatabase, localOwnerConfiguration, setupLocalOwner } from "../docker/setup-local-owner.mjs";

const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const env = { DCHAT_LOCAL_OWNER_SETUP: "enabled", DCHAT_PUBLIC_ORIGIN: "http://localhost:3210",
  DCHAT_BOOTSTRAP_OWNER_EMAIL: "owner@dchat.local", DCHAT_BOOTSTRAP_OWNER_PASSWORD: "Local-owner-test-password-only" };
function fixture() {
  const db = new DatabaseSync(":memory:");
  for (const entry of JSON.parse(source("drizzle/meta/_journal.json")).entries) db.exec(source(`drizzle/${entry.tag}.sql`));
  db.exec("INSERT INTO tenants (id,slug,name) VALUES ('old','old','Existing workspace'); INSERT INTO users (id,tenant_id,email,display_name) VALUES ('old-user','old','existing@test.local','Existing user')");
  return db;
}

test("local setup finds the versioned D1 database without confusing Miniflare metadata or cache", () => {
  const database = `/data/wrangler/v3/d1/miniflare-D1DatabaseObject/${"a".repeat(64)}.sqlite`;
  const files = ["/data/wrangler/v3/d1/miniflare-D1DatabaseObject/metadata.sqlite", database,
    `/data/wrangler/v3/cache/miniflare-CacheObject/${"b".repeat(64)}.sqlite`];
  assert.equal(findLocalDatabase(files), database);
  assert.throws(() => findLocalDatabase(files.filter((path) => path !== database)));
  assert.throws(() => findLocalDatabase([...files, database.replace("a".repeat(64), "b".repeat(64))]));
});

test("local owner setup requires explicit local-only configuration and refuses remote storage", () => {
  assert.equal(localOwnerConfiguration(env).origin, "http://localhost:3210");
  for (const override of [{ DCHAT_LOCAL_OWNER_SETUP: "disabled" }, { DCHAT_PUBLIC_ORIGIN: "https://dchat.example" },
    { DCHAT_PUBLIC_ORIGIN: "http://192.168.1.5:3210" }, { DCHAT_PUBLIC_ORIGIN: "http://localhost.evil.test" },
    { DCHAT_PUBLIC_ORIGIN: "http://user:pass@localhost" }, { DCHAT_LIBSQL_URL: "libsql://remote" },
    { DCHAT_S3_ENDPOINT: "https://s3.example" }, { DCHAT_BOOTSTRAP_OWNER_PASSWORD: "short" }]) {
    assert.throws(() => localOwnerConfiguration({ ...env, ...override }));
  }
});

test("local setup creates an isolated owner with a compatible hash and preserves existing accounts", () => {
  const db = fixture();
  try {
    const before = db.prepare("SELECT * FROM users WHERE id='old-user'").get();
    const result = setupLocalOwner(db, env);
    assert.equal(result.created, true);
    const owner = db.prepare("SELECT * FROM users WHERE email=?").get(env.DCHAT_BOOTSTRAP_OWNER_EMAIL);
    assert.equal(owner.role, "owner");
    assert.equal(owner.status, "active");
    assert.equal(owner.tenant_id, "tenant-dchat-local");
    const hash = db.prepare("SELECT password_hash FROM auth_accounts WHERE user_id=?").get(owner.id).password_hash;
    const [algorithm, rounds, salt, digest] = hash.split("$");
    assert.equal(algorithm, "pbkdf2-sha256");
    assert.equal(rounds, "600000");
    assert.equal(pbkdf2Sync(env.DCHAT_BOOTSTRAP_OWNER_PASSWORD, Buffer.from(salt, "base64url"), 600000, 32, "sha256").toString("base64url"), digest);
    assert.equal(hash.includes(env.DCHAT_BOOTSTRAP_OWNER_PASSWORD), false);
    assert.deepEqual(db.prepare("SELECT * FROM users WHERE id='old-user'").get(), before);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action='auth.local.container_owner_setup'").get().n, 1);
    assert.equal(setupLocalOwner(db, env).created, false);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM auth_accounts").get().n, 1);
  } finally { db.close(); }
});

test("local setup never resets passwords or restores disabled users", () => {
  const db = fixture();
  try {
    setupLocalOwner(db, env);
    const hash = db.prepare("SELECT password_hash FROM auth_accounts").get().password_hash;
    assert.throws(() => setupLocalOwner(db, { ...env, DCHAT_BOOTSTRAP_OWNER_PASSWORD: "Another-local-password" }), /not changed/);
    assert.equal(db.prepare("SELECT password_hash FROM auth_accounts").get().password_hash, hash);
    db.prepare("UPDATE users SET status='disabled' WHERE email=?").run(env.DCHAT_BOOTSTRAP_OWNER_EMAIL);
    assert.throws(() => setupLocalOwner(db, env), /not changed/);
    assert.equal(db.prepare("SELECT status FROM users WHERE email=?").get(env.DCHAT_BOOTSTRAP_OWNER_EMAIL).status, "disabled");
  } finally { db.close(); }
});

test("local setup refuses email conflicts and existing workspaces instead of granting privileges", () => {
  const db = fixture();
  try {
    assert.throws(() => setupLocalOwner(db, { ...env, DCHAT_BOOTSTRAP_OWNER_EMAIL: "existing@test.local" }), /not changed/);
    assert.equal(db.prepare("SELECT role FROM users WHERE id='old-user'").get().role, "member");
    db.exec("INSERT INTO tenants (id,slug,name) VALUES ('tenant-dchat-local','dchat-local','Previously created')");
    assert.throws(() => setupLocalOwner(db, env), /workspace already exists/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM auth_accounts").get().n, 0);
  } finally { db.close(); }
});

test("local setup is atomic if a dependent write fails", () => {
  const db = fixture();
  try {
    db.exec("CREATE TRIGGER reject_setup BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT,'test rollback'); END;");
    assert.throws(() => setupLocalOwner(db, env), /test rollback/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tenants").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM auth_accounts").get().n, 0);
  } finally { db.close(); }
});

test("operator setup is absent from the cloud image and public worker environment", () => {
  assert.match(source("Dockerfile.web"), /COPY docker\/setup-local-owner.mjs/);
  assert.doesNotMatch(source("Dockerfile"), /setup-local-owner/);
  assert.doesNotMatch(source("docker/write-worker-env.mjs"), /DCHAT_LOCAL_OWNER_SETUP/);
  assert.match(source("docker-compose.local.yml"), /DCHAT_LOCAL_OWNER_SETUP: enabled/);
  assert.doesNotMatch(source("docker-compose.yml"), /DCHAT_LOCAL_OWNER_SETUP/);
  assert.match(source("docker/setup-local-owner.mjs"), /walk\("\/data\/wrangler"\)/);
  assert.doesNotMatch(source("docker/setup-local-owner.mjs"), /walk\("\/data\/wrangler\/d1"\)/);
  assert.match(source("scripts/setup-local-owner.mjs"), /\/api\/admin\/overview/);
});
