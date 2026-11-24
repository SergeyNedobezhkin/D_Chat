import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import test from "node:test";

class ApiError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const http = { ApiError, requiredString(value, name, { min, max }) { if (typeof value !== "string" || value.length < min || value.length > max) throw new ApiError(400, "INVALID_FIELD", name); return value; } };
function load(path, dependencies) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, require(name) { if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`); return dependencies[name]; }, crypto: webcrypto, TextEncoder, TextDecoder, Uint8Array, Uint32Array, btoa, atob, Date, process: { env: { DCHAT_AUTH_SECRET: "verification-unit-test-secret-32-bytes-long" } } });
  return exports;
}
const cryptoTools = load("lib/server/auth-crypto.ts", { "./http": http });

test("Unicode search folds full Cyrillic names and treats wildcard characters literally without D1 pattern limits", () => {
  const { caseFoldSearchSql } = load("lib/server/search-pattern.ts", {});
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE names (name TEXT)");
    const match = (text, query) => {
      const normalized = query.toLocaleLowerCase("ru");
      db.exec("DELETE FROM names");
      db.prepare("INSERT INTO names VALUES (?)").run(text);
      const expression = caseFoldSearchSql("name", normalized);
      assert.doesNotMatch(expression, /\bGLOB\b|\bLIKE\b/);
      return db.prepare(`SELECT instr(${expression}, ?) > 0 AS result FROM names`).get(normalized).result === 1;
    };
    assert.ok(match("Аня Смирнова", "аня"));
    assert.ok(match("алёна", "АЛЁНА"));
    assert.ok(match("User [test] * ?", "[test] * ?"));
    assert.ok(!match("Every user", "*"));
    assert.ok(!match("Every user", "?"));
    assert.ok(match("User@email.test", "EMAIL"));
    assert.ok(match("Аня Смирнова", "АНЯ СМИРНОВА"));
    assert.ok(match("АНЯ СМИРНОВА", "аня смирнова"));
    const alphabet = "АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ";
    assert.ok(match(alphabet.repeat(3), alphabet.toLowerCase().repeat(3)));
    assert.ok(match("Проверка [QA]*? ' OR 1=1 --", "[qa]*? ' or 1=1 --"));
    assert.ok(!match("Unrelated user", "' or 1=1 --"));
    const diverse = Array.from({length:100}, (_, index) => String.fromCodePoint(0x400 + index)).join("");
    assert.ok(match(diverse.toUpperCase(), diverse.toLowerCase()));
  } finally { db.close(); }
});

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE tenants (id TEXT PRIMARY KEY, status TEXT);
    CREATE TABLE users (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT, updated_at TEXT);
    CREATE TABLE auth_accounts (id TEXT PRIMARY KEY, user_id TEXT, provider TEXT, password_hash TEXT);
    CREATE TABLE email_verifications (challenge_hash TEXT PRIMARY KEY, user_id TEXT UNIQUE, account_id TEXT, password_hash TEXT, code_hash TEXT, expires_at TEXT, attempts INTEGER DEFAULT 0, consumed_at TEXT);
    CREATE TABLE audit_log (id TEXT PRIMARY KEY, tenant_id TEXT, actor_id TEXT, action TEXT, entity_type TEXT, entity_id TEXT, metadata_json TEXT, occurred_at TEXT);
    INSERT INTO tenants VALUES ('t1','active');
    INSERT INTO users VALUES ('u1','t1','invited',NULL);
    INSERT INTO auth_accounts VALUES ('a1','u1','local','credential-generation-1');`);
  function prepare(sql) {
    const statement = db.prepare(sql);
    return { bind(...args) {
      return { run: async () => statement.run(...args), first: async () => statement.get(...args), execute() { return { results: statement.columns().length ? statement.all(...args) : (statement.run(...args), []) }; } };
    } };
  }
  const d1 = { prepare, async batch(statements) {
    db.exec("BEGIN");
    try { const results = statements.map((statement) => statement.execute()); db.exec("COMMIT"); return results; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  } };
  let sentCode;
  let rejectDelivery = false;
  const verificationModule = load("lib/server/email-verification.ts", {
    "drizzle-orm": { eq: () => true },
    "@/db": { getD1Binding: () => d1, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ ...db.prepare("SELECT * FROM users WHERE id='u1'").get(), tenantId: "t1", email: "qa@example.test" }] }) }) }) }) },
    "@/db/schema": { users: { id: "id" } },
    "./auth-crypto": cryptoTools,
    "./auth-rate-limit": { consumeAuthRateLimit: async () => {} },
    "./http": http,
    "./verification-mail": { requireVerificationMail() {}, async sendVerificationCode(email, code) { if (rejectDelivery) throw new ApiError(503, "EMAIL_DELIVERY_FAILED", "delivery failed"); sentCode = code; } },
  });
  return { db, module: verificationModule, code: () => sentCode, failDelivery: () => { rejectDelivery = true; }, request: new Request("http://localhost/api/auth/verify-email"), viewer: { id: "u1", email: "qa@example.test", status: "invited" } };
}

test("email OTP activates exactly once; database contains no raw challenge or code", async () => {
  const f = fixture();
  try {
    const issued = await f.module.issueEmailVerification(f.request, f.viewer);
    const row = f.db.prepare("SELECT * FROM email_verifications").get();
    assert.equal(issued.challenge.length, 43);
    assert.match(f.code(), /^\d{8}$/);
    assert.notEqual(row.challenge_hash, issued.challenge);
    assert.notEqual(row.code_hash, f.code());
    const payload = { challenge: issued.challenge, code: f.code() };
    assert.equal((await f.module.verifyEmailCode(f.request, payload)).status, "active");
    assert.equal(f.db.prepare("SELECT action FROM audit_log").get().action, "auth.local.email_verified");
    await assert.rejects(f.module.verifyEmailCode(f.request, payload), { code: "INVALID_VERIFICATION_CODE" });
  } finally { f.db.close(); }
});

test("five failed codes lock the challenge even when the next code is correct", async () => {
  const f = fixture();
  try {
    const issued = await f.module.issueEmailVerification(f.request, f.viewer);
    for (let i = 0; i < 5; i++) await assert.rejects(f.module.verifyEmailCode(f.request, { challenge: issued.challenge, code: f.code() === "00000000" ? "11111111" : "00000000" }));
    await assert.rejects(f.module.verifyEmailCode(f.request, { challenge: issued.challenge, code: f.code() }));
    assert.equal(f.db.prepare("SELECT status FROM users").get().status, "invited");
  } finally { f.db.close(); }
});

for (const [scenario, sql] of [
  ["expired code", "UPDATE email_verifications SET expires_at='2000-01-01T00:00:00.000Z'"],
  ["disabled account", "UPDATE users SET status='disabled'"],
  ["suspended tenant", "UPDATE tenants SET status='suspended'"],
  ["replaced credential", "UPDATE auth_accounts SET password_hash='changed'"],
  ["OAuth-retired local account", "DELETE FROM auth_accounts"],
  ["already active account", "UPDATE users SET status='active'"],
]) test(`email OTP rejects ${scenario}`, async () => {
  const f = fixture();
  try {
    const issued = await f.module.issueEmailVerification(f.request, f.viewer);
    f.db.exec(sql);
    await assert.rejects(f.module.verifyEmailCode(f.request, { challenge: issued.challenge, code: f.code() }), { code: "INVALID_VERIFICATION_CODE" });
  } finally { f.db.close(); }
});

test("resend revokes the previous challenge; mail failure leaves no usable challenge", async () => {
  const f = fixture();
  try {
    const first = await f.module.issueEmailVerification(f.request, f.viewer);
    const firstCode = f.code();
    await f.module.issueEmailVerification(f.request, f.viewer);
    await assert.rejects(f.module.verifyEmailCode(f.request, { challenge: first.challenge, code: firstCode }));
    f.failDelivery();
    await assert.rejects(f.module.issueEmailVerification(f.request, f.viewer), { code: "EMAIL_DELIVERY_FAILED" });
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM email_verifications").get().n, 0);
  } finally { f.db.close(); }
});
