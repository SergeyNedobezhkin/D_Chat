// Operator-only setup. Not an HTTP endpoint and not included in the cloud image.
import { pbkdf2Sync, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

export function localOwnerConfiguration(env) {
  const origin = new URL(env.DCHAT_PUBLIC_ORIGIN || "https://invalid.invalid");
  if (env.DCHAT_LOCAL_OWNER_SETUP !== "enabled" ||
      origin.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(origin.hostname) ||
      origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash ||
      env.DCHAT_LIBSQL_URL || env.DCHAT_S3_ENDPOINT) {
    throw new Error("Owner setup is allowed only in the standalone, loopback-only local container.");
  }
  const email = (env.DCHAT_BOOTSTRAP_OWNER_EMAIL || "").trim().toLowerCase();
  const password = env.DCHAT_BOOTSTRAP_OWNER_PASSWORD || "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
      password.trim().length < 12 || password.length > 128) {
    throw new Error("Set valid DCHAT_BOOTSTRAP_OWNER_EMAIL and a 12–128 character password in .env, then recreate the container.");
  }
  return { email, password, origin: origin.origin, tenantId: "tenant-dchat-local" };
}

export function findLocalDatabase(files) {
  const databases = files.filter((path) => path.includes("/d1/") && /^[a-f0-9]{64}\.sqlite$/.test(basename(path)));
  if (databases.length !== 1) throw new Error("Expected exactly one initialized local DChat database.");
  return databases[0];
}

function matchesPassword(password, encoded = "") {
  const [format, rounds, salt, digest, ...extra] = encoded.split("$");
  const iterations = Number(rounds);
  if (format !== "pbkdf2-sha256" || extra.length || !Number.isSafeInteger(iterations) ||
      iterations < 100000 || iterations > 1000000 || !salt || !digest) return false;
  const expected = Buffer.from(digest, "base64url");
  const saltBytes = Buffer.from(salt, "base64url");
  if (expected.length !== 32 || saltBytes.length < 16) return false;
  return timingSafeEqual(expected, pbkdf2Sync(password, saltBytes, iterations, 32, "sha256"));
}

export function setupLocalOwner(db, env) {
  const { email, password, origin, tenantId } = localOwnerConfiguration(env);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
  try {
    const existing = db.prepare(`SELECT u.id, u.tenant_id, u.role, u.status, u.account_type,
      t.status AS tenant_status, a.password_hash
      FROM users u LEFT JOIN tenants t ON t.id=u.tenant_id
      LEFT JOIN auth_accounts a ON a.user_id=u.id AND a.provider='local' AND a.provider_subject=u.email
      WHERE u.email=?`).get(email);
    if (existing) {
      if (existing.tenant_id !== tenantId || existing.role !== "owner" || existing.status !== "active" ||
          existing.tenant_status !== "active" || existing.account_type !== "internal" ||
          !matchesPassword(password, existing.password_hash || "")) {
        throw new Error("This email already belongs to an account. Its password, role and access were not changed.");
      }
      db.exec("COMMIT");
      return { created: false, email, origin };
    }
    if (db.prepare("SELECT id FROM tenants WHERE id=? OR slug=?").get(tenantId, "dchat-local")) {
      throw new Error("The local workspace already exists. No account was added or modified.");
    }
    const salt = randomBytes(16);
    const hash = ["pbkdf2-sha256", 600000, salt.toString("base64url"),
      pbkdf2Sync(password, salt, 600000, 32, "sha256").toString("base64url")].join("$");
    const userId = `user_${randomUUID()}`;
    const now = new Date().toISOString();
    db.prepare("INSERT INTO tenants (id,slug,name,status,created_at,updated_at) VALUES (?,?,?,'active',?,?)")
      .run(tenantId, "dchat-local", "DChat · локальная версия", now, now);
    db.prepare(`INSERT INTO users (id,tenant_id,email,display_name,role,account_type,status,
      accent_color,chat_wallpaper,created_at,updated_at) VALUES (?,?,?,?,'owner','internal','active','emerald','plain',?,?)`)
      .run(userId, tenantId, email, "Владелец DChat", now, now);
    db.prepare(`INSERT INTO auth_accounts (id,user_id,provider,provider_subject,password_hash,created_at,updated_at)
      VALUES (?,?,'local',?,?,?,?)`).run(`auth_${randomUUID()}`, userId, email, hash, now, now);
    db.prepare(`INSERT INTO audit_log (id,tenant_id,actor_id,action,entity_type,entity_id,metadata_json,occurred_at)
      VALUES (?,?,?,'auth.local.container_owner_setup','user',?,'{"source":"local-docker-operator"}',?)`)
      .run(`audit_${randomUUID()}`, tenantId, userId, userId, now);
    db.exec("COMMIT");
    return { created: true, email, origin };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    localOwnerConfiguration(process.env); // Fail closed before opening any database.
    const walk = (path) => readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? walk(join(path, entry.name)) : [join(path, entry.name)]);
    // Wrangler versions nest local bindings beneath a versioned state directory.
    const db = new DatabaseSync(findLocalDatabase(walk("/data/wrangler")));
    try { console.log(JSON.stringify(setupLocalOwner(db, process.env))); } finally { db.close(); }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
