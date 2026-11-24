import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");
const migrationNames = [
  "0000_dear_black_crow.sql",
  "0001_rapid_wendigo.sql",
  "0002_black_mastermind.sql",
  "0003_messy_dark_phoenix.sql",
  "0004_curvy_squadron_supreme.sql",
  "0005_huge_marvex.sql",
  "0006_free_vertigo.sql",
  "0007_tough_swordsman.sql",
  "0008_dapper_sunset_bain.sql",
  "0009_sturdy_tusk.sql",
  "0010_sad_gorgon.sql",
  "0011_curvy_moondragon.sql",
  "0012_nice_abomination.sql",
  "0013_woozy_king_bedlam.sql",
];

test("trusted Caddy origin is canonical and client proxy headers are overwritten", async () => {
  const [http, oauth, caddy] = await Promise.all([
    source("lib/server/http.ts"),
    source("lib/server/oauth.ts"),
    source("ops/Caddyfile"),
  ]);

  assert.match(http, /getCanonicalPublicOrigin\(request\)/);
  assert.match(http, /DCHAT_PUBLIC_ORIGIN/);
  assert.match(http, /DCHAT_TRUST_PROXY_HEADERS !== "enabled"/);
  assert.match(http, /trustedProxySameOrigin/);
  assert.match(http, /fetchSite === "same-origin"/);
  assert.match(http, /x-forwarded-proto/);
  assert.match(http, /x-forwarded-host/);
  assert.match(
    oauth,
    /getObservedRequestOrigin\(request\) !== getPublicOrigin\(request\)/,
  );
  assert.doesNotMatch(
    oauth,
    /new URL\(request\.url\)\.origin !== getPublicOrigin\(request\)/,
  );

  for (const header of [
    "X-Forwarded-For",
    "X-Real-IP",
    "CF-Connecting-IP",
    "X-Forwarded-Proto",
    "X-Forwarded-Host",
  ]) {
    assert.equal(
      caddy.match(new RegExp(`header_up ${header.replaceAll("-", "\\-")}`, "g"))
        ?.length,
      2,
    );
  }
  assert.equal(caddy.match(/header_up -Forwarded/g)?.length, 2);
  const scheduledBlockPosition = caddy.indexOf(
    "respond @internal_scheduled 404",
  );
  assert.match(
    caddy,
    /@internal_scheduled path \/__dchat_internal_scheduled \/__scheduled/,
  );
  assert.ok(
    scheduledBlockPosition > 0 &&
      scheduledBlockPosition < caddy.indexOf("reverse_proxy web:3000"),
  );
});

test("Docker starts only after baseline detection and pending D1 migrations", async () => {
  const [
    dockerfile,
    timewebDockerfile,
    entrypoint,
    envWriter,
    baseline,
    compose,
    s3Proxy,
    workerRunner,
  ] = await Promise.all([
    source("Dockerfile.web"),
    source("Dockerfile"),
    source("docker/web-entrypoint.sh"),
    source("docker/write-worker-env.mjs"),
    source("docker/d1-baseline.sql"),
    source("docker-compose.yml"),
    source("docker/s3-proxy.mjs"),
    source("docker/run-worker.mjs"),
  ]);

  assert.match(dockerfile, /COPY --from=build \/workspace\/drizzle \.\/migrations/);
  assert.match(dockerfile, /docker\/d1-baseline\.sql/);
  for (const runtimeDockerfile of [dockerfile, timewebDockerfile]) {
    assert.match(runtimeDockerfile, /wrangler@4\.(?:120\.1|168\.0)/);
    assert.match(runtimeDockerfile, /--include=optional/);
    assert.match(runtimeDockerfile, /node -e "require\('workerd'\)"/);
    assert.doesNotMatch(runtimeDockerfile, /wrangler@4\.118\.0/);
  }
  assert.match(timewebDockerfile, /wrangler@4\.120\.1/);
  assert.match(timewebDockerfile, /dchat-timeweb-runtime-npm-v3/);
  assert.match(
    timewebDockerfile,
    /@cloudflare\/workerd-linux-64@1\.20260804\.1/,
  );
  assert.match(dockerfile, /dchat-web-runtime-npm-v3/);
  assert.doesNotMatch(dockerfile, /@cloudflare\/workerd-linux-64/);
  assert.match(timewebDockerfile, /HEALTHCHECK/);
  assert.match(envWriter, /migrations_dir:\s*"\/app\/migrations"/);
  for (const variable of [
    "DCHAT_REGISTRATION_TENANT_ID",
    "DCHAT_REGISTRATION_APPROVAL",
    "DCHAT_BOOTSTRAP_OWNER_EMAIL",
    "DCHAT_BOOTSTRAP_OWNER_PASSWORD",
    "DCHAT_BOOTSTRAP_OWNER_RECOVERY",
    "DCHAT_BOOTSTRAP_TENANT_NAME",
    "DCHAT_LIBSQL_URL",
    "DCHAT_LIBSQL_AUTH_TOKEN",
    "DCHAT_S3_ENDPOINT",
    "DCHAT_S3_BUCKET",
    "DCHAT_S3_REGION",
    "DCHAT_S3_ACCESS_KEY_ID",
    "DCHAT_S3_SECRET_ACCESS_KEY",
    "DCHAT_REQUIRE_DURABLE_STORAGE",
    "DCHAT_VAPID_SUBJECT",
    "DCHAT_VAPID_PUBLIC_KEY",
    "DCHAT_VAPID_PRIVATE_KEY",
    "DCHAT_TURN_URLS",
    "DCHAT_TURN_USERNAME",
    "DCHAT_TURN_CREDENTIAL",
  ]) {
    assert.match(envWriter, new RegExp(`"${variable}"`));
  }
  assert.match(
    compose,
    /DCHAT_BOOTSTRAP_OWNER_RECOVERY:\s*\$\{DCHAT_BOOTSTRAP_OWNER_RECOVERY:-disabled\}/,
  );
  assert.match(
    compose,
    /DCHAT_REGISTRATION_APPROVAL:\s*\$\{DCHAT_REGISTRATION_APPROVAL:-automatic\}/,
  );
  const baselinePosition = entrypoint.indexOf("d1 execute DB");
  const migrationsPosition = entrypoint.indexOf("d1 migrations apply DB");
  const serverPosition = entrypoint.indexOf('node "$WRANGLER" dev');
  const runnerPosition = entrypoint.indexOf("run-worker.mjs");
  assert.ok(
    baselinePosition > 0 &&
      migrationsPosition > baselinePosition &&
      serverPosition > migrationsPosition &&
      runnerPosition > serverPosition,
  );
  assert.match(entrypoint, /set -eu/);
  assert.match(entrypoint, /timeout --signal=TERM --kill-after=2s 120s/);
  assert.match(dockerfile, /wrangler@4\.168\.0/);
  assert.match(dockerfile, /apt-get install -y --no-install-recommends ca-certificates/);
  assert.match(await source("docker-compose.local.yml"), /CLOUDFLARE_CF_FETCH_ENABLED:\s*"false"/);
  assert.match(entrypoint, /BASELINE_STATUS/);
  assert.match(entrypoint, /MIGRATIONS_STATUS/);
  assert.match(entrypoint, /grep -q '\"success\": false'/);
  assert.match(entrypoint, /LAST_MIGRATION/);
  assert.match(entrypoint, /No migrations to apply/);
  assert.match(entrypoint, /grep -q '✅'/);
  assert.match(entrypoint, /tail -n 1 .*grep -q '\^\]\$'/);
  assert.match(entrypoint, /DCHAT_REQUIRE_DURABLE_STORAGE/);
  assert.match(entrypoint, /DCHAT_LIBSQL_URL/);
  assert.match(entrypoint, /DCHAT_S3_ENDPOINT/);
  assert.match(entrypoint, /s3-proxy\.mjs/);
  assert.doesNotMatch(entrypoint, /--test-scheduled/);
  assert.match(entrypoint, /exec node \/usr\/local\/lib\/dchat\/run-worker\.mjs/);
  assert.match(workerRunner, /method: "POST"/);
  assert.match(workerRunner, /createHmac\("sha256", secret\)/);
  assert.match(workerRunner, /x-dchat-scheduler-token/);
  const tokenValidationPosition = workerRunner.indexOf(
    "const token = schedulerToken()",
  );
  const childSpawnPosition = workerRunner.indexOf("const child = spawn");
  assert.ok(
    tokenValidationPosition >= 0 && childSpawnPosition > tokenValidationPosition,
  );
  assert.match(envWriter, /DCHAT_S3_TRANSPORT_ENDPOINT/);
  assert.match(s3Proxy, /outside the configured bucket/);
  for (const runtimeDockerfile of [dockerfile, timewebDockerfile]) {
    assert.match(runtimeDockerfile, /docker\/s3-proxy\.mjs/);
    assert.match(runtimeDockerfile, /docker\/run-worker\.mjs/);
  }
  assert.match(workerRunner, /SCHEDULE_INTERVAL_MS = 60_000/);
  assert.match(workerRunner, /http:\/\/127\.0\.0\.1:/);
  assert.match(workerRunner, /new URL\("\/__dchat_internal_scheduled"/);
  assert.match(workerRunner, /process\.once\("SIGTERM"/);
  assert.match(workerRunner, /process\.once\("SIGINT"/);
  assert.match(workerRunner, /child\.kill\(signal\)/);
  assert.match(workerRunner, /activeController\?\.abort/);
  assert.match(entrypoint, /remote durable schema/);
  assert.match(baseline, /CREATE TABLE IF NOT EXISTS d1_migrations/);
  for (const name of migrationNames) {
    assert.match(baseline, new RegExp(name.replaceAll(".", "\\.")));
  }
});

test("App Platform can use persistent libSQL plus private S3 storage", async () => {
  const [database, libsqlAdapter, s3Adapter, envExample] = await Promise.all([
    source("db/index.ts"),
    source("db/libsql-d1.ts"),
    source("db/s3-r2.ts"),
    source(".env.example"),
  ]);

  assert.match(database, /DCHAT_LIBSQL_URL/);
  assert.match(database, /createLibSqlD1Binding/);
  assert.match(database, /drizzleLibSql/);
  assert.match(libsqlAdapter, /createLibSqlD1Binding/);
  assert.match(libsqlAdapter, /client\.batch/);
  assert.match(database, /DCHAT_S3_ENDPOINT/);
  assert.match(database, /createS3R2Binding/);
  assert.match(s3Adapter, /new AwsClient/);
  assert.match(s3Adapter, /headers\.set\("range"/);
  assert.match(s3Adapter, /crypto\.subtle\.digest\("SHA-256"/);
  assert.doesNotMatch(
    s3Adapter,
    /headers\.set\("x-amz-content-sha256",\s*"UNSIGNED-PAYLOAD"/,
  );
  assert.match(envExample, /DCHAT_REQUIRE_DURABLE_STORAGE=disabled/);
});

test("D1 baseline upgrades fresh, pre-product and schema-init databases idempotently", async () => {
  const baseline = await source("docker/d1-baseline.sql");
  const migrations = new Map(
    await Promise.all(
      migrationNames.map(async (name) => [
        name,
        await source(`drizzle/${name}`),
      ]),
    ),
  );
  const productMigration = migrations.get(
    "0004_curvy_squadron_supreme.sql",
  );
  assert.doesNotMatch(productMigration, /PRAGMA foreign_keys\s*=\s*OFF/i);
  assert.match(productMigration, /PRAGMA defer_foreign_keys=ON/);
  assert.match(productMigration, /__dchat_receipts_0004/);
  assert.match(productMigration, /__dchat_message_reactions_0004/);
  assert.match(
    productMigration,
    /REFERENCES `__new_messages`\(`id`\)/,
  );

  const fresh = new DatabaseSync(":memory:");
  try {
    fresh.exec("PRAGMA foreign_keys = ON");
    fresh.exec(baseline);
    assert.deepEqual(appliedNames(fresh), []);
    applyPending(fresh, migrations);
    applyRuntimeConversationCompatibility(fresh);
    assert.deepEqual(appliedNames(fresh), migrationNames);
    assertSchemaCurrent(fresh);
  } finally {
    fresh.close();
  }

  const legacy = new DatabaseSync(":memory:");
  try {
    legacy.exec("PRAGMA foreign_keys = ON");
    for (const name of migrationNames.slice(0, 4)) {
      executeMigration(legacy, migrations.get(name));
    }
    seedLegacyMessagingData(legacy);
    legacy.exec(baseline);
    assert.deepEqual(appliedNames(legacy), migrationNames.slice(0, 4));
    applyPending(legacy, migrations);
    applyRuntimeConversationCompatibility(legacy);
    assert.deepEqual(appliedNames(legacy), migrationNames);
    assertSchemaCurrent(legacy);
    assertMessagingDataPreserved(legacy);
  } finally {
    legacy.close();
  }

  const schemaInitEquivalent = new DatabaseSync(":memory:");
  try {
    schemaInitEquivalent.exec("PRAGMA foreign_keys = ON");
    for (const name of migrationNames.slice(0, -1)) {
      executeMigration(schemaInitEquivalent, migrations.get(name));
    }
    applyRuntimeConversationCompatibility(schemaInitEquivalent);
    executeMigration(
      schemaInitEquivalent,
      migrations.get(migrationNames.at(-1)),
    );
    schemaInitEquivalent.exec(baseline);
    schemaInitEquivalent.exec(baseline);
    assert.deepEqual(appliedNames(schemaInitEquivalent), migrationNames);
    assertSchemaCurrent(schemaInitEquivalent);
  } finally {
    schemaInitEquivalent.close();
  }
});

test("call cleanup and push retry dispatch are scheduled every minute", async () => {
  const [calls, maintenance, worker, vite, schema, migration] =
    await Promise.all([
      source("lib/server/calls.ts"),
      source("lib/server/call-maintenance.ts"),
      source("worker/index.ts"),
      source("vite.config.ts"),
      source("db/schema.ts"),
      source("drizzle/0006_free_vertigo.sql"),
    ]);

  assert.doesNotMatch(calls, /cleanupExpiredCalls/);
  assert.match(calls, /maybeCleanupExpiredCallState/);
  assert.match(maintenance, /LAZY_CLEANUP_INTERVAL_MS = 60_000/);
  assert.match(maintenance, /tenant_id = \? AND active_key = 'active'/);
  assert.match(worker, /async scheduled\(/);
  assert.match(worker, /import \{ getD1Binding \} from "\.\.\/db"/);
  assert.match(worker, /const database = getD1Binding\(\)/);
  assert.match(worker, /cleanupExpiredCallState\(database/);
  assert.match(worker, /dispatchNotificationOutboxBatch\(database, env\)/);
  assert.match(worker, /dispatchNotificationOutboxBatch\(getD1Binding\(\), env\)/);
  assert.doesNotMatch(worker, /(?:cleanupExpiredCallState|dispatchNotificationOutboxBatch)\(env\.DB/);
  assert.match(worker, /INTERNAL_SCHEDULE_PATH = "\/__dchat_internal_scheduled"/);
  assert.match(worker, /x-dchat-scheduler-token/);
  assert.match(worker, /name: "HMAC", hash: "SHA-256"/);
  assert.match(worker, /timingSafeAsciiEqual/);
  assert.match(vite, /crons:\s*\["\* \* \* \* \*"\]/);
  assert.match(
    vite,
    /TIMEWEB_WORKER_COMPATIBILITY_DATE = "2026-08-06"/,
  );
  assert.match(
    vite,
    /compatibility_date:\s*TIMEWEB_WORKER_COMPATIBILITY_DATE/,
  );
  for (const index of [
    "calls_active_expiry_idx",
    "calls_tenant_active_expiry_idx",
    "call_events_tenant_expiry_idx",
  ]) {
    assert.match(schema, new RegExp(index));
    assert.match(migration, new RegExp(index));
  }
});

test("Docker ships a restricted TURN relay and a non-printing release env generator", async () => {
  const [compose, localEnv, cloudEnv, generator, releaseFlow] = await Promise.all([
    source("docker-compose.yml"),
    source(".env.docker.example"),
    source(".env.cloud.example"),
    source("scripts/generate-release-env.mjs"),
    source("scripts/verify-release-flow.mjs"),
  ]);

  assert.match(compose, /coturn\/coturn:4\.15\.0-r0/);
  assert.match(compose, /--lt-cred-mech/);
  assert.match(compose, /--no-multicast-peers/);
  assert.match(compose, /DCHAT_TURN_EXTERNAL_IP/);
  assert.match(compose, /DCHAT_TURN_MIN_PORT:-49160/);
  assert.match(compose, /DCHAT_TURN_MAX_PORT:-49200/);
  assert.match(compose, /cap_drop:\s*[\s\S]*-\s+ALL/);
  assert.match(compose, /cap_add:\s*[\s\S]*NET_BIND_SERVICE/);
  assert.match(compose, /turnutils_stunclient/);
  for (const env of [localEnv, cloudEnv]) {
    for (const key of [
      "DCHAT_TURN_REALM",
      "DCHAT_TURN_BIND_IP",
      "DCHAT_TURN_EXTERNAL_IP",
      "DCHAT_TURN_MIN_PORT",
      "DCHAT_TURN_MAX_PORT",
      "COTURN_IMAGE",
      "DCHAT_REGISTRATION_TENANT_ID",
      "DCHAT_BOOTSTRAP_TENANT_NAME",
      "DCHAT_BOOTSTRAP_OWNER_EMAIL",
      "DCHAT_BOOTSTRAP_OWNER_PASSWORD",
      "DCHAT_BOOTSTRAP_OWNER_RECOVERY",
    ]) {
      assert.match(env, new RegExp(`^${key}=`, "m"));
    }
  }
  assert.match(generator, /DCHAT_AUTH_SECRET: secret\(48\)/);
  assert.match(generator, /DCHAT_BOOTSTRAP_OWNER_PASSWORD: secret\(32\)/);
  assert.match(generator, /DCHAT_REGISTRATION_APPROVAL: "automatic"/);
  assert.match(generator, /DCHAT_VAPID_PUBLIC_KEY: vapidPublicKey/);
  assert.match(generator, /DCHAT_VAPID_PRIVATE_KEY: vapidPrivateKey/);
  assert.match(generator, /JWT_ACCESS_SECRET: secret\(48\)/);
  assert.match(generator, /Secrets were not printed/);
  assert.doesNotMatch(generator, /console\.log\(values\)/);
  assert.match(releaseFlow, /text: "Release smoke: message delivery"/);
  assert.doesNotMatch(releaseFlow, /body: "Release smoke: message delivery"/);
  assert.match(releaseFlow, /await verifyCall\("video"\)/);
  assert.match(releaseFlow, /await verifyCall\("audio"\)/);
  assert.match(releaseFlow, /started\.call\?\.mode !== mode/);
  assert.match(releaseFlow, /videoCall:\s*\{/);
  assert.match(releaseFlow, /audioCall:\s*\{/);
});

function applyPending(database, migrations) {
  for (const [name, sql] of migrations) {
    if (appliedNames(database).includes(name)) continue;
    executeMigration(database, sql);
    database
      .prepare("INSERT INTO d1_migrations (name) VALUES (?)")
      .run(name);
  }
}

function applyRuntimeConversationCompatibility(database) {
  const columns = database
    .prepare("PRAGMA table_info(conversations)")
    .all()
    .map((row) => row.name);
  if (columns.includes("room_type")) return;
  database.exec(
    "ALTER TABLE conversations ADD COLUMN room_type TEXT NOT NULL DEFAULT 'chat' CHECK (room_type IN ('chat','meeting'))",
  );
  database.exec(
    "UPDATE conversations SET room_type = 'meeting' WHERE kind = 'customer'",
  );
}

function executeMigration(database, sql) {
  assert.equal(typeof sql, "string");
  database.exec("BEGIN");
  try {
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) database.exec(statement);
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function appliedNames(database) {
  return database
    .prepare("SELECT name FROM d1_migrations ORDER BY id")
    .all()
    .map((row) => row.name);
}

function assertSchemaCurrent(database) {
  const userColumns = database
    .prepare("PRAGMA table_info(users)")
    .all()
    .map((row) => row.name);
  for (const column of [
    "avatar_object_key",
    "presence_state",
    "accent_color",
    "chat_density",
    "chat_wallpaper",
    "call_hd_video",
  ]) {
    assert.ok(userColumns.includes(column));
  }
  const messageColumns = database
    .prepare("PRAGMA table_info(messages)")
    .all()
    .map((row) => row.name);
  assert.ok(messageColumns.includes("forwarded_from_id"));
  assert.ok(messageColumns.includes("media_id"));
  const conversationColumns = database
    .prepare("PRAGMA table_info(conversations)")
    .all()
    .map((row) => row.name);
  assert.ok(conversationColumns.includes("room_type"));
  assert.ok(
    database
      .prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'contacts'",
      )
      .get(),
  );
  const messageForeignKeys = database
    .prepare("PRAGMA foreign_key_list(messages)")
    .all();
  for (const column of ["reply_to_id", "forwarded_from_id"]) {
    assert.equal(
      messageForeignKeys.find((row) => row.from === column)?.table,
      "messages",
    );
  }
  for (const table of [
    "calls",
    "call_participants",
    "call_events",
    "push_subscriptions",
    "notification_preferences",
    "conversation_notification_preferences",
    "notification_outbox",
    "conversation_pins",
    "user_conversation_pins",
  ]) {
    assert.ok(
      database
        .prepare(
          "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .get(table),
    );
  }
  for (const index of [
    "calls_active_expiry_idx",
    "calls_tenant_active_expiry_idx",
    "call_events_tenant_expiry_idx",
  ]) {
    assert.ok(
      database
        .prepare(
          "SELECT 1 AS present FROM sqlite_master WHERE type = 'index' AND name = ?",
        )
        .get(index),
    );
  }
}

function seedLegacyMessagingData(database) {
  database.exec(`
    INSERT INTO tenants (id, slug, name)
    VALUES ('tenant_seed', 'seed', 'Seed tenant');
    INSERT INTO users (id, tenant_id, email, display_name)
    VALUES
      ('user_seed_1', 'tenant_seed', 'one@example.test', 'One'),
      ('user_seed_2', 'tenant_seed', 'two@example.test', 'Two');
    INSERT INTO conversations (
      id, tenant_id, kind, title, created_by
    ) VALUES (
      'conversation_seed', 'tenant_seed', 'direct', 'Seed chat', 'user_seed_1'
    );
    INSERT INTO members (tenant_id, conversation_id, user_id, role)
    VALUES
      ('tenant_seed', 'conversation_seed', 'user_seed_1', 'owner'),
      ('tenant_seed', 'conversation_seed', 'user_seed_2', 'member');
    INSERT INTO messages (
      id, tenant_id, conversation_id, sender_id, kind, body, reply_to_id
    ) VALUES
      (
        'message_seed_1', 'tenant_seed', 'conversation_seed',
        'user_seed_1', 'text', 'First', NULL
      ),
      (
        'message_seed_2', 'tenant_seed', 'conversation_seed',
        'user_seed_2', 'text', 'Reply', 'message_seed_1'
      );
    INSERT INTO receipts (
      tenant_id, message_id, user_id, delivered_at, read_at
    ) VALUES (
      'tenant_seed', 'message_seed_1', 'user_seed_2',
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z'
    );
    INSERT INTO message_reactions (
      tenant_id, message_id, user_id, emoji
    ) VALUES (
      'tenant_seed', 'message_seed_1', 'user_seed_2', '👍'
    );
  `);
}

function assertMessagingDataPreserved(database) {
  const profileDefaults = database
    .prepare(
      "SELECT presence_state, accent_color, chat_density FROM users WHERE id = 'user_seed_1'",
    )
    .get();
  assert.equal(profileDefaults?.presence_state, "available");
  assert.equal(profileDefaults?.accent_color, "sapphire");
  assert.equal(profileDefaults?.chat_density, "comfortable");
  assert.equal(
    database
      .prepare("SELECT reply_to_id FROM messages WHERE id = 'message_seed_2'")
      .get()?.reply_to_id,
    "message_seed_1",
  );
  assert.equal(
    database.prepare("SELECT COUNT(*) AS value FROM receipts").get()?.value,
    1,
  );
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS value FROM message_reactions")
      .get()?.value,
    1,
  );
  assert.equal(
    database
      .prepare(
        "SELECT room_type FROM conversations WHERE id = 'conversation_seed'",
      )
      .get()?.room_type,
    "chat",
  );
  assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  database.exec(`
    INSERT INTO messages (
      id, tenant_id, conversation_id, sender_id, kind, body
    ) VALUES (
      'message_seed_video', 'tenant_seed', 'conversation_seed',
      'user_seed_1', 'video', ''
    )
  `);
}
