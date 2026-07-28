import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("workspace bootstrap filters stale customer memberships before hydration", async () => {
  const chat = await source("lib/server/chat.ts");
  const workspaceStart = chat.indexOf("export async function loadWorkspace");
  const workspaceEnd = chat.indexOf(
    "export async function loadConversationMessages",
  );
  const workspace = chat.slice(workspaceStart, workspaceEnd);

  assert.match(
    workspace,
    /viewer\.accountType === "customer"[\s\S]{0,100}eq\(conversations\.kind, "customer"\)/,
  );
  assert.ok(
    workspace.indexOf('viewer.accountType === "customer"') <
      workspace.indexOf("loadBoundedConversationMembers"),
  );
});
