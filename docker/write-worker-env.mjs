import { readFileSync, writeFileSync } from "node:fs";

const allowedEnvironment = [
  "NODE_ENV",
  "DCHAT_AUTH_SECRET",
  "DCHAT_MAIL_PROVIDER",
  "DCHAT_MAIL_API_KEY",
  "DCHAT_MAIL_FROM",
  "DCHAT_LIBSQL_URL",
  "DCHAT_LIBSQL_AUTH_TOKEN",
  "DCHAT_S3_ENDPOINT",
  "DCHAT_S3_BUCKET",
  "DCHAT_S3_REGION",
  "DCHAT_S3_ACCESS_KEY_ID",
  "DCHAT_S3_SECRET_ACCESS_KEY",
  "DCHAT_REQUIRE_DURABLE_STORAGE",
  "DCHAT_PUBLIC_ORIGIN",
  "DCHAT_UI_BACKEND",
  "DCHAT_NEST_API_ORIGIN",
  "DCHAT_REALTIME_ORIGIN",
  "DCHAT_NEST_ORGANIZATION_SLUG",
  "DCHAT_SECURE_COOKIES",
  "DCHAT_TRUST_PROXY_HEADERS",
  "DCHAT_TRUST_SITES_IDENTITY",
  "DCHAT_DEMO_BOOTSTRAP",
  "DCHAT_DEMO_OWNER_EMAIL",
  "DCHAT_REGISTRATION_TENANT_ID",
  "DCHAT_REGISTRATION_APPROVAL",
  "DCHAT_BOOTSTRAP_OWNER_EMAIL",
  "DCHAT_BOOTSTRAP_OWNER_PASSWORD",
  "DCHAT_BOOTSTRAP_OWNER_RECOVERY",
  "DCHAT_BOOTSTRAP_TENANT_NAME",
  "DCHAT_GITHUB_CLIENT_ID",
  "DCHAT_GITHUB_CLIENT_SECRET",
  "DCHAT_GOOGLE_CLIENT_ID",
  "DCHAT_GOOGLE_CLIENT_SECRET",
  "DCHAT_VAPID_SUBJECT",
  "DCHAT_VAPID_PUBLIC_KEY",
  "DCHAT_VAPID_PRIVATE_KEY",
  "DCHAT_TURN_URLS",
  "DCHAT_TURN_USERNAME",
  "DCHAT_TURN_CREDENTIAL",
];

const workerEnvironment = Object.fromEntries(
  allowedEnvironment
  .filter((name) => Object.hasOwn(process.env, name))
  .map((name) => [name, process.env[name] ?? ""]),
);

if (workerEnvironment.DCHAT_LIBSQL_URL) {
  workerEnvironment.DCHAT_LIBSQL_URL = "http://127.0.0.1:3334";
}

if (workerEnvironment.DCHAT_S3_ENDPOINT) {
  workerEnvironment.DCHAT_S3_TRANSPORT_ENDPOINT = "http://127.0.0.1:3335";
}

const payload = Object.entries(workerEnvironment)
  .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
  .join("\n");

writeFileSync("/tmp/dchat-worker.env", `${payload}\n`, {
  encoding: "utf8",
  mode: 0o600,
});

const workerConfig = JSON.parse(
  readFileSync("/app/dist/server/wrangler.json", "utf8"),
);
workerConfig.main = "/app/dist/server/index.js";
workerConfig.assets = {
  ...(workerConfig.assets ?? {}),
  directory: "/app/dist/client",
};
workerConfig.d1_databases = (workerConfig.d1_databases ?? []).map(
  (database) =>
    database.binding === "DB"
      ? { ...database, migrations_dir: "/app/migrations" }
      : database,
);

writeFileSync(
  "/tmp/dchat-migrations-wrangler.json",
  `${JSON.stringify(workerConfig)}\n`,
  {
    encoding: "utf8",
    mode: 0o600,
  },
);
