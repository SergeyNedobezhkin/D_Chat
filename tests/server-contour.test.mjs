import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("workspace bootstrap hydrates every approved membership without account-type contours", async () => {
  const chat = await source("lib/server/chat.ts");
  const workspaceStart = chat.indexOf("export async function loadWorkspace");
  const workspaceEnd = chat.indexOf(
    "export async function loadConversationMessages",
  );
  const workspace = chat.slice(workspaceStart, workspaceEnd);

  assert.match(workspace, /eq\(members\.tenantId, viewer\.tenantId\)/);
  assert.match(workspace, /eq\(members\.userId, viewer\.id\)/);
  assert.match(workspace, /eq\(conversations\.status, "active"\)/);
  assert.doesNotMatch(workspace, /viewer\.accountType === "customer"/);
  assert.match(workspace, /loadBoundedConversationMembers/);
});
