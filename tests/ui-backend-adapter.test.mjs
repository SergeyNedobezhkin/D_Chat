import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("UI backend flag defaults to Edge and is forwarded to the worker", async () => {
  const [page, example, compose, workerEnv] = await Promise.all([
    source("app/page.tsx"),
    source(".env.example"),
    source("docker-compose.yml"),
    source("docker/write-worker-env.mjs"),
  ]);

  assert.match(page, /backend=\{process\.env\.DCHAT_UI_BACKEND\}/u);
  assert.match(example, /DCHAT_UI_BACKEND=edge/u);
  assert.match(compose, /DCHAT_UI_BACKEND:\s*\$\{DCHAT_UI_BACKEND:-edge\}/u);
  assert.match(workerEnv, /"DCHAT_UI_BACKEND"/u);
});

test("session restoration goes through the backend adapter with Edge fallback", async () => {
  const [backend, experience] = await Promise.all([
    source("app/backend.ts"),
    source("app/DChatExperience.tsx"),
  ]);

  assert.match(backend, /export interface BackendAdapter/u);
  assert.match(backend, /return value === "nestjs" \? "nestjs" : "edge"/u);
  assert.match(backend, /return edgeAdapter/u);
  assert.match(experience, /createBackendAdapter\(backend\)/u);
  assert.match(experience, /backendAdapter\.getSession\(\)/u);
  assert.doesNotMatch(experience, /fetch\("\/api\/auth\/me"/u);
});
