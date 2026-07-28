import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("demo provisioning is explicitly gated and keeps production identity mandatory", async () => {
  const [demo, bootstrap, demoRoute] = await Promise.all([
    source("lib/server/demo.ts"),
    source("app/api/bootstrap/route.ts"),
    source("app/api/demo/bootstrap/route.ts"),
  ]);

  assert.match(
    demo,
    /process\.env\.DCHAT_DEMO_BOOTSTRAP === "enabled"/,
  );
  assert.match(demo, /assertDemoBootstrapEnabled\(\);/);
  assert.match(demo, /getTrustedSitesIdentity\(request\)/);
  assert.match(
    demo,
    /process\.env\.NODE_ENV === "development" && isDemoBootstrapEnabled\(\)/,
  );
  assert.match(demo, /demo\.owner@dchat\.local/);
  assert.match(demo, /process\.env\.DCHAT_DEMO_OWNER_EMAIL/);
  assert.match(demo, /identity\.email !== configuredOwnerEmail/);
  assert.match(demo, /DEMO_OWNER_REQUIRED/);
  assert.match(demo, /process\.env\.NODE_ENV === "development"/);
  assert.match(demo, /audit-demo-bootstrap/);
  assert.match(demo, /demo\.owner\.rebound/);
  assert.match(demo, /eq\(users\.id, DEMO_OWNER_USER_ID\)/);
  assert.match(demo, /viewer\.id !== DEMO_OWNER_USER_ID/);
  assert.match(demo, /hasPreexistingDemoState/);
  assert.match(demo, /operationRequests\.tenantId/);
  assert.doesNotMatch(demo, /request\.headers\.get\([^)]*demo/i);
  assert.match(bootstrap, /await requireViewer\(request\)/);
  assert.doesNotMatch(bootstrap, /bootstrapDemo/);
  assert.match(demoRoute, /requireSameOriginMutation\(request\)/);
  assert.match(demoRoute, /await bootstrapDemo\(request\)/);
});

test("bootstrap is bounded and unread counts use the complete receipt set", async () => {
  const chat = await source("lib/server/chat.ts");

  assert.match(chat, /WORKSPACE_CONVERSATION_LIMIT = 50/);
  assert.match(chat, /PREVIEWED_CONVERSATION_LIMIT = 6/);
  assert.match(chat, /MESSAGE_PREVIEW_LIMIT = 30/);
  assert.match(chat, /MEMBER_PREVIEW_LIMIT = 24/);
  assert.match(chat, /ROW_NUMBER\(\) OVER \(/);
  assert.match(chat, /PARTITION BY conversation_id/);
  assert.match(chat, /message_rank <= \?/);
  assert.match(chat, /NOT EXISTS \(/);
  assert.match(chat, /r\.read_at IS NOT NULL/);
  assert.match(chat, /GROUP BY r\.message_id/);
  assert.match(chat, /GROUP BY message_id, emoji/);
  assert.doesNotMatch(chat, /\.limit\(200\)/);
});

test("conversation and reaction writes are tenant-scoped, audited and outboxed", async () => {
  const [createRoute, reactionRoute, conversationMutation, reactionMutation] =
    await Promise.all([
      source("app/api/conversations/route.ts"),
      source(
        "app/api/conversations/[conversationId]/messages/[messageId]/reactions/route.ts",
      ),
      source("lib/server/conversation-mutations.ts"),
      source("lib/server/reactions.ts"),
    ]);

  for (const route of [createRoute, reactionRoute]) {
    assert.match(route, /requireSameOriginMutation\(request\)/);
    assert.match(route, /requireViewer\(request\)/);
    assert.match(route, /ensureD1Schema\(\)/);
  }
  assert.match(createRoute, /conversation: result\.conversation/);
  assert.match(reactionRoute, /reactions: result\.reactions/);

  assert.match(conversationMutation, /eq\(users\.tenantId, viewer\.tenantId\)/);
  assert.match(conversationMutation, /conversation\.create/);
  assert.match(conversationMutation, /chat\.conversation\.created\.v1/);
  assert.match(conversationMutation, /findOperationRequest/);
  assert.match(conversationMutation, /IDEMPOTENCY_KEY_REUSED|requestHash/);

  assert.match(reactionMutation, /requireConversationAccess\(/);
  assert.match(reactionMutation, /message\.reaction\.add/);
  assert.match(reactionMutation, /message\.reaction\.remove/);
  assert.match(reactionMutation, /chat\.message\.reaction\.added\.v1/);
  assert.match(reactionMutation, /chat\.message\.reaction\.removed\.v1/);
  assert.match(reactionMutation, /messageReactions\.tenantId/);
  assert.match(reactionMutation, /isUniqueConstraintError/);
  assert.match(reactionMutation, /findOperationRequest/);
});

test("D1 migration persists reaction uniqueness and expiring idempotency keys", async () => {
  const [migration, tenantMigration] = await Promise.all([
    source("drizzle/0001_rapid_wendigo.sql"),
    source("drizzle/0002_black_mastermind.sql"),
  ]);

  assert.match(migration, /CREATE TABLE `message_reactions`/);
  assert.match(
    migration,
    /PRIMARY KEY\(`message_id`, `user_id`, `emoji`\)/,
  );
  assert.match(migration, /REFERENCES `messages`\(`id`\)/);
  assert.match(migration, /CREATE TABLE `operation_requests`/);
  assert.match(
    migration,
    /PRIMARY KEY\(`tenant_id`, `actor_id`, `scope`, `client_nonce`\)/,
  );
  assert.match(migration, /`expires_at` text NOT NULL/);
  assert.match(
    migration,
    /messages_tenant_conversation_sender_status_idx/,
  );
  assert.match(tenantMigration, /CREATE TABLE `tenants`/);
  assert.match(tenantMigration, /CREATE UNIQUE INDEX `tenants_slug_uidx`/);
});
