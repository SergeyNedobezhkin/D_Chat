import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const env = parseEnv(readFileSync(join(root, ".env"), "utf8"));
const result = spawnSync("docker", ["compose", "-p", "d-chat", "-f", "docker-compose.local.yml",
  "exec", "-T", "web", "node", "--no-warnings", "/usr/local/lib/dchat/setup-local-owner.mjs"],
{ cwd: root, encoding: "utf8", windowsHide: true, timeout: 30000 });
if (result.error || result.status !== 0) {
  throw new Error(result.stderr?.trim() || result.error?.message || "Local owner setup failed.");
}
const setup = JSON.parse(result.stdout.trim());
// Verify real HTTP login, session and admin access before handing credentials over.
let cookie = "";
const request = async (path, body) => {
  const response = await fetch(new URL(path, setup.origin), {
    method: body ? "POST" : "GET",
    headers: { origin: setup.origin, ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10000),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(`${path}: ${response.status} ${payload.error?.code || "failed"}`);
  if (response.headers.getSetCookie().length) cookie = response.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
  return payload;
};
try {
  const login = await request("/api/auth/login", { email: setup.email, password: env.DCHAT_BOOTSTRAP_OWNER_PASSWORD });
  if (login.viewer?.role !== "owner" || !cookie) throw new Error("Owner session was not issued.");
  await request("/api/auth/me");
  await request("/api/bootstrap");
  await request("/api/admin/overview");
  mkdirSync(join(root, "outputs"), { recursive: true });
  const output = join(root, "outputs", "local-access.txt");
  writeFileSync(output, ["DChat — доступ только к локальной сборке", `Адрес: ${setup.origin}`,
    `Админка: ${setup.origin}/admin`, `Email: ${setup.email}`, `Пароль: ${env.DCHAT_BOOTSTRAP_OWNER_PASSWORD}`,
    "", "Это отдельный локальный аккаунт. Старые аккаунты и чаты не изменены.",
    "Не публикуйте этот файл и .env. Для входа выберите «Войти», а не регистрацию.", ""].join("\n"), { mode: 0o600 });
  console.log(`${setup.created ? "Created" : "Verified"} local owner. Login, session, workspace and admin API: OK.`);
  console.log(`Credentials saved to ${output} (not printed).`);
} finally {
  if (cookie) await request("/api/auth/logout", {}).catch(() => {});
}
