import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";

const hash = () => randomBytes(32).toString("hex");
const prisma = "apps/api/prisma";
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();

// Never consume DATABASE_URL from the caller. Only this container belongs to the test.
async function startDatabase(t) {
  const password = hash();
  const id = docker("run", "-d", "-p", "127.0.0.1::5432",
    "-e", "POSTGRES_PASSWORD=" + password, "postgres:16-alpine");
  t.after(() => { docker("rm", "-fv", id); });
  const port = docker("port", id, "5432/tcp").match(/^127\.0\.0\.1:(\d+)$/)[1];
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      docker("exec", id, "pg_isready", "-h", "127.0.0.1", "-U", "postgres");
      return `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
    } catch {
      await delay(500);
    }
  }
  assert.fail("Disposable PostgreSQL did not start");
}

export async function seed(db, password) {
  const tenant = await db.tenant.create({ data: { name: "Проверка", slug: randomUUID() } });
  const tenantId = tenant.id;
  const users = [];
  for (const owner of [true, false]) {
    const user = await db.user.create({ data: {
      tenantId, email: randomUUID() + "@example.test", displayName: owner ? "А" : "Б",
      status: owner ? "ACTIVE" : "SUSPENDED", roles: owner ? ["OWNER", "ADMIN"] : ["EMPLOYEE"],
      passwordHash: await argon2.hash(owner ? password : randomUUID()),
    } });
    users.push(user);
    const expiresAt = new Date(Date.now() + 3600000);
    await db.refreshToken.create({ data: {
      tenantId, userId: user.id, familyId: randomUUID(), tokenHash: hash(),
      expiresAt, familyExpiresAt: expiresAt, revokedAt: owner ? null : new Date(),
    } });
  }
  for (const title of ["Первый", "Второй 🌍"]) {
    const chat = await db.chat.create({ data: {
      tenantId, title, type: "GROUP", createdById: users[0].id,
    } });
    for (const user of users) {
      const link = { tenantId, chatId: chat.id };
      await db.chatMember.create({ data: {
        ...link, userId: user.id, role: user === users[0] ? "OWNER" : "MEMBER",
      } });
      await db.message.create({ data: { ...link, senderId: user.id, text: title + randomUUID() } });
    }
  }
  return { tenant, owner: users[0] };
}

export async function snapshot(db) {
  const result = {};
  for (const [table, count] of Object.entries({
    tenant: 1, user: 2, refreshToken: 2, chat: 2, chatMember: 4, message: 4,
  })) {
    const orderBy = table === "chatMember" ? [{ chatId: "asc" }, { userId: "asc" }] : { id: "asc" };
    result[table] = await db[table].findMany({ orderBy });
    assert.equal(result[table].length, count, table);
  }
  return result;
}

export async function prepareUpgrade(t, previous) {
  const source = join(prisma, "migrations");
  const names = readdirSync(source, { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort().slice(0, previous + 1);
  assert.equal(names[19], "20261215190000_google_preview");
  const dir = mkdtempSync(join(tmpdir(), "dchat-upgrade-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const schema = join(dir, "schema.prisma");
  cpSync(join(prisma, "schema.prisma"), schema);
  const copy = (name) => cpSync(join(source, name), join(dir, "migrations", name), { recursive: true });
  copy("migration_lock.toml");
  names.slice(0, previous).forEach(copy);
  const url = await startDatabase(t);
  const db = new PrismaClient({
    datasourceUrl: url,
    // Preserve the full pre-22 projection during older upgrades. Test new columns separately.
    omit: { user: { jobTitle:true, bio:true, presenceState:true, statusText:true,
      statusEmoji:true, statusExpiresAt:true, accentColor:true, profileBadge:true } },
  });
  t.after(async () => db.$disconnect());
  async function deploy(count) {
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy", "--schema", schema],
      { env: { ...process.env, DATABASE_URL: url }, stdio: "inherit" });
    const applied = await db.$queryRaw`SELECT migration_name FROM _prisma_migrations
      WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`;
    assert.deepEqual(applied.map((row) => row.migration_name), names.slice(0, count));
  }
  return { url, db, names, copy, deploy };
}

export const legacyMedia = {
  id:true, tenantId:true, chatId:true, uploaderId:true, objectKey:true,
  fileName:true, mimeType:true, size:true, durationMs:true, purpose:true,
  status:true, createdAt:true, deletedAt:true,
};

// The v26 client can write defaults for columns absent in older databases.
export async function insertLegacyMedia(db, data) {
  const id = randomUUID();
  await db.$executeRaw`INSERT INTO "MediaObject"
    (id,"tenantId","chatId","uploaderId","objectKey","fileName","mimeType",size,purpose,status,"deletedAt")
    VALUES (${id}::uuid,${data.tenantId}::uuid,${data.chatId ?? null}::uuid,${data.uploaderId}::uuid,
      ${data.objectKey},${data.fileName},${data.mimeType},${data.size},${data.purpose}::"MediaPurpose",
      ${data.status ?? "AVAILABLE"}::"MediaStatus",${data.deletedAt ?? null})`;
  return db.mediaObject.findUniqueOrThrow({where:{id},select:legacyMedia});
}
