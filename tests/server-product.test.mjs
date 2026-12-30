import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("active conversations refresh new messages without a page reload", async () => {
  const shell = await source("app/DChatShell.tsx");

  assert.match(shell, /refreshLatestMessages/);
  assert.match(shell, /setInterval\(refreshLatestMessages, 1_500\)/);
  assert.match(shell, /visibilitychange/);
  assert.match(shell, /navigator\.onLine/);
  assert.match(
    shell,
    /loadConversationMessagePage\(selected\.id, null, false, true\)/,
  );
});

test("workspace opens on the conversation list without demo or first-chat fallback", async () => {
  const shell = await source("app/DChatShell.tsx");

  assert.match(
    shell,
    /const \[selectedId, setSelectedId\] = useState\(""\)/,
  );
  assert.match(
    shell,
    /useState<"list" \| "chat">\("list"\)/,
  );
  assert.match(shell, /useState<Conversation\[\]>\(\[\]\)/);
  assert.doesNotMatch(shell, /conversationItems\[0\]/);
  assert.doesNotMatch(shell, /apiConversations\[0\]/);
  assert.doesNotMatch(shell, /\/api\/demo\/bootstrap/);
  assert.doesNotMatch(shell, /setDataMode\("demo"\)/);
  assert.doesNotMatch(shell, /const demoConversations/);
  assert.match(shell, /setWorkspaceError/);
  assert.match(shell, /setWorkspaceLoadAttempt\(\(attempt\) => attempt \+ 1\)/);
  assert.match(shell, /DChat не выбирает его за вас/);
});

test("unread badges clear only after a successful receipt from a visible chat", async () => {
  const shell = await source("app/DChatShell.tsx");
  const chooseStart = shell.indexOf("const chooseConversation");
  const chooseEnd = shell.indexOf("const showToast", chooseStart);
  const receiptStart = shell.indexOf("const markVisibleConversationRead");
  const loaderStart = shell.indexOf("const loadConversationMessagePage");
  assert.ok(
    chooseStart > 0 &&
      chooseEnd > chooseStart &&
      receiptStart > chooseEnd &&
      loaderStart > receiptStart,
  );

  const choose = shell.slice(chooseStart, chooseEnd);
  const receipt = shell.slice(receiptStart, loaderStart);
  const loader = shell.slice(loaderStart, shell.indexOf("useEffect", loaderStart));
  assert.doesNotMatch(choose, /unread:\s*0/);
  assert.doesNotMatch(choose, /\/read`/);
  assert.match(receipt, /selectedConversationIdRef\.current !== conversationId/);
  assert.match(receipt, /if \(!response\.ok\)/);
  assert.ok(receipt.indexOf("unread: 0") > receipt.indexOf("if (!response.ok)"));
  assert.match(receipt, /failedReadReceiptsRef\.current\.set/);
  assert.match(receipt, /failedReceipt\.retryAfter > Date\.now\(\)/);
  assert.match(receipt, /retryAfter: Date\.now\(\) \+ 7_000/);
  assert.doesNotMatch(receipt, /setToast\(/);
  assert.match(
    loader,
    /!prepend && cursor === null[\s\S]*markVisibleConversationRead/,
  );
});

test("an owner can create an empty chat and add participants later", async () => {
  const [shell, mutations, route] = await Promise.all([
    source("app/DChatShell.tsx"),
    source("lib/server/conversation-mutations.ts"),
    source("app/api/conversations/[conversationId]/members/route.ts"),
  ]);

  assert.match(
    shell,
    /const participantCount = selectedNewChatUsers\.length \+ inviteEmails\.length/,
  );
  assert.match(shell, /const kind = createsDirectConversation \? "direct" : "group"/);
  assert.match(shell, /memberTargetConversationId/);
  assert.match(shell, /\/members`/);
  assert.match(shell, /Добавить участников/);
  assert.doesNotMatch(
    shell,
    /Добавьте существующего клиента или email гостя для встречи/,
  );
  assert.match(mutations, /export async function addConversationMember/);
  assert.match(mutations, /requireConversationAccess\(viewer, conversationId, "read"\)/);
  assert.match(mutations, /DIRECT_MEMBERSHIP_FIXED/);
  assert.match(mutations, /conversation\.member\.add/);
  assert.match(route, /requireSameOriginMutation\(request\)/);
  assert.match(route, /requireViewer\(request\)/);
});

test("the authenticated administrator role reaches the admin navigation immediately", async () => {
  const [experience, shell, page] = await Promise.all([
    source("app/DChatExperience.tsx"),
    source("app/DChatShell.tsx"),
    source("app/admin/page.tsx"),
  ]);

  assert.match(experience, /role: payload\.viewer\.role/);
  assert.match(experience, /role: auth\.viewer\.role/);
  assert.match(shell, /\["owner", "admin"\]/);
  assert.match(shell, /viewerIsAdmin &&/);
  assert.match(shell, /href="\/admin"/);
  assert.match(page, /viewer\.role === "owner" \|\| viewer\.role === "admin"/);
  assert.match(page, /viewer\.accountType === "internal"/);
  assert.match(page, /redirect\("\/"\)/);
});

test("directory search and chat membership remain tenant scoped", async () => {
  const [directory, conversations, route] = await Promise.all([
    source("lib/server/directory.ts"),
    source("lib/server/conversation-mutations.ts"),
    source("app/api/users/search/route.ts"),
  ]);

  assert.match(directory, /tenant_id = \?/);
  assert.match(directory, /status = 'active'/);
  assert.doesNotMatch(directory, /Customer accounts cannot browse/);
  assert.match(directory, /instr\(/);
  assert.match(directory, /caseFoldSearchSql/);
  assert.match(route, /requireViewer\(request\)/);
  assert.match(route, /ensureD1Schema\(\)/);
  assert.match(conversations, /input\.memberIds/);
  assert.match(conversations, /input\.participantIds/);
  assert.match(conversations, /AMBIGUOUS_MEMBERS/);
  assert.match(conversations, /findExistingDirectConversation/);
  assert.match(conversations, /c\.tenant_id = \?/);
  assert.match(conversations, /requestedIds\.length > 0[\s\S]{0,500}: \[\]/);
  assert.doesNotMatch(conversations, /const candidates = await db/);
});

test("contacts are persisted, searchable and can create a direct chat", async () => {
  const [shell, contacts, route] = await Promise.all([
    source("app/DChatShell.tsx"),
    source("lib/server/contacts.ts"),
    source("app/api/contacts/route.ts"),
  ]);

  assert.match(shell, /const openDirectory = \(\) =>/);
  assert.match(shell, /\/api\/users\/search\?q=/);
  assert.match(shell, /\/api\/contacts\?limit=100/);
  assert.match(shell, /const toggleContact = async/);
  assert.match(shell, /const openDirectConversation = async \(user: ApiUser\)/);
  assert.match(shell, /kind: "direct"/);
  assert.match(shell, /onClick=\{openDirectory\}/);
  assert.match(shell, />Контакты</);
  assert.match(contacts, /owner_user_id = \?/);
  assert.match(contacts, /INSERT OR IGNORE INTO contacts/);
  assert.match(contacts, /DELETE FROM contacts/);
  assert.match(route, /requireSameOriginMutation\(request\)/);
  assert.match(route, /export async function DELETE/);
  assert.doesNotMatch(shell, /className="workspace-card"/);
});

test("invitation tokens are high entropy, stored only as hashes and audited", async () => {
  const [service, schema, migration, createRoute, acceptRoute] =
    await Promise.all([
      source("lib/server/invitations.ts"),
      source("db/schema.ts"),
      source("drizzle/0004_curvy_squadron_supreme.sql"),
      source("app/api/invitations/route.ts"),
      source("app/api/invitations/accept/route.ts"),
    ]);

  assert.match(service, /randomToken\(32\)/);
  assert.match(service, /sha256Base64Url\(`dchat-invite-v1:\$\{token\}`\)/);
  assert.match(service, /tokenHash/);
  assert.match(service, /invitation\.issue/);
  assert.match(service, /invitation\.revoke/);
  assert.match(service, /invitation\.accept/);
  assert.match(service, /centrally disabled account cannot be reactivated/);
  assert.match(service, /existing account does not match the conversation contour/);
  assert.match(service, /getPublicOrigin\(request\)/);
  assert.match(service, /inviteUrl\.hash\s*=/);
  assert.doesNotMatch(service, /inviteUrl\.searchParams\.set\("token"/);
  assert.match(schema, /tokenHash: text\("token_hash"\)\.notNull\(\)/);
  assert.doesNotMatch(schema, /token: text\("token"/);
  assert.match(migration, /CREATE TABLE `invitations`/);
  assert.doesNotMatch(migration, /`token` text/);
  for (const route of [createRoute, acceptRoute]) {
    assert.match(route, /requireSameOriginMutation\(request\)/);
    assert.match(route, /ensureD1Schema\(\)/);
  }
});

test("invite onboarding keeps the bearer secret out of navigation state and creates a revocable session", async () => {
  const [service, acceptRoute, invitePage, inviteClient, session] =
    await Promise.all([
      source("lib/server/invitations.ts"),
      source("app/api/invitations/accept/route.ts"),
      source("app/invite/page.tsx"),
      source("app/invite/InviteOnboarding.tsx"),
      source("lib/server/session.ts"),
    ]);

  assert.match(invitePage, /referrer:\s*"no-referrer"/);
  assert.match(invitePage, /index:\s*false/);
  assert.match(inviteClient, /window\.location\.hash/);
  assert.match(inviteClient, /window\.history\.replaceState/);
  assert.match(inviteClient, /window\.location\.pathname/);
  assert.match(
    inviteClient,
    /fragmentTokenRef\.current === undefined[\s\S]{0,500}fragmentTokenRef\.current/,
  );
  assert.doesNotMatch(
    inviteClient,
    /return \(\) => \{[\s\S]{0,180}fragmentTokenRef\.current\s*=/,
  );
  assert.doesNotMatch(inviteClient, /localStorage|sessionStorage|console\./);
  assert.doesNotMatch(inviteClient, /searchParams\.get\("token"\)/);

  assert.match(service, /hashPassword\(password\)/);
  assert.match(service, /provider:\s*"local"/);
  assert.match(service, /INVITATION_ACCOUNT_EXISTS/);
  assert.match(service, /authenticatedViewer\.id !== existingUser\.id/);
  assert.match(service, /mode === "existing"/);
  assert.doesNotMatch(service, /\.update\(users\)/);
  assert.match(service, /FK-backed compare-and-set guard/);
  assert.match(service, /eq\(invitations\.status,\s*"pending"\)/);

  assert.match(acceptRoute, /resolveRequestViewer\(request\)/);
  assert.match(acceptRoute, /createAppSession\(request, result\.user\.id\)/);
  assert.match(acceptRoute, /setSessionCookie\(response, request, sessionToken\)/);
  assert.match(acceptRoute, /toPublicAuthViewer\(result\.user\)/);
  assert.match(session, /revokeAppSession\(request\)/);
  assert.match(session, /HttpOnly; SameSite=Lax/);
});

test("approved users share normal chats and empty chat membership is never guessed", async () => {
  const [access, conversations] = await Promise.all([
    source("lib/server/access.ts"),
    source("lib/server/conversation-mutations.ts"),
  ]);
  assert.doesNotMatch(access, /viewer\.accountType === "customer"/);
  assert.match(access, /eq\(members\.userId, viewer\.id\)/);
  assert.match(access, /eq\(members\.tenantId, viewer\.tenantId\)/);
  assert.match(access, /CONVERSATION_NOT_FOUND/);
  assert.doesNotMatch(conversations, /Customer users can only join/);
  assert.match(conversations, /requestedIds\.length > 0[\s\S]+:\s*\[\]/);
  assert.doesNotMatch(conversations, /const candidates = await db/);
});

test("legacy external invitations stay constrained while the admin UI issues normal DChat invites", async () => {
  const [service, adminListRoute, adminRevokeRoute, adminConsole] =
    await Promise.all([
      source("lib/server/invitations.ts"),
      source("app/api/admin/invitations/route.ts"),
      source("app/api/admin/invitations/[invitationId]/route.ts"),
      source("app/admin/AdminConsole.tsx"),
    ]);

  assert.match(service, /CONTOUR_ROLE_MISMATCH/);
  assert.match(
    service,
    /accountType === "customer" \? "guest" : requestedTenantRole/,
  );
  assert.match(
    service,
    /accountType === "customer" \? "guest" : requestedMemberRole/,
  );
  assert.match(service, /Customer accounts cannot manage invitations/);
  assert.doesNotMatch(
    service,
    /return\s*\{[\s\S]{0,300}\binvitation:[\s\S]{0,300}\btoken,\s*\}/,
  );

  for (const route of [adminListRoute, adminRevokeRoute]) {
    assert.match(route, /requireAdmin\(viewer\)/);
  }

  assert.match(adminConsole, /const accountType = "internal" as const/);
  assert.match(adminConsole, /option !== "guest"/);
  assert.doesNotMatch(adminConsole, /nextAccountType === "customer"/);
  assert.doesNotMatch(adminConsole, /<option value="customer">/);
});

test("invitation acceptance revalidates target governance and channel posting rights", async () => {
  const service = await source("lib/server/invitations.ts");

  assert.ok(
    (service.match(/conversation\.kind === "direct"/g) ?? []).length >= 2,
    "direct conversations must be rejected both when issuing and accepting an invite",
  );
  assert.match(
    service,
    /row\.accountType === "customer"[\s\S]{0,120}requireFeatureEnabled\(row\.tenantId, "external_guests"\)/,
  );
  assert.match(
    service,
    /const effectiveMemberRole =[\s\S]{0,100}row\.accountType === "customer" \? "guest" : row\.memberRole/,
  );
  assert.match(
    service,
    /canPost:\s*!targetIsChannel \|\| effectiveMemberRole === "admin"/,
  );
});

test("voice and video media are membership gated, bounded and non-cacheable", async () => {
  const [media, uploadRoute, downloadRoute, env, caddy] = await Promise.all([
    source("lib/server/media.ts"),
    source("app/api/conversations/[conversationId]/media/route.ts"),
    source("app/api/media/[mediaId]/route.ts"),
    source("cloudflare-env.d.ts"),
    source("ops/Caddyfile"),
  ]);

  assert.match(media, /requireConversationAccess\(viewer, conversationId, "post"\)/);
  assert.match(media, /requireConversationAccess\(viewer, media\.conversationId, "read"\)/);
  assert.match(media, /100 \* 1024 \* 1024/);
  assert.match(media, /MEDIA_TYPE_FORBIDDEN/);
  assert.match(media, /private, no-store, max-age=0/);
  assert.match(media, /x-content-type-options/);
  assert.match(media, /content-security-policy/);
  assert.match(media, /accept-ranges/);
  assert.match(media, /content-range/);
  assert.match(media, /status = 206/);
  assert.match(media, /sanitizeFileName/);
  assert.match(media, /httpMetadata:\s*\{\s*contentType:\s*mimeType\s*\}/);
  assert.match(uploadRoute, /requireSameOriginMutation\(request\)/);
  assert.match(downloadRoute, /requireViewer\(request\)/);
  assert.match(env, /MEDIA: R2Bucket/);
  assert.match(caddy, /request_body\s*\{\s*max_size 101MB\s*\}/);
});

test("recorded media retries reuse upload identity and respect read-only chats", async () => {
  const shell = await source("app/DChatShell.tsx");

  const pendingTypeStart = shell.indexOf("type PendingMedia =");
  const pendingType = shell.slice(pendingTypeStart, pendingTypeStart + 500);
  assert.ok(pendingTypeStart > 0);
  assert.match(pendingType, /clientNonce: string/);
  assert.match(pendingType, /upload\?: \{/);
  assert.match(pendingType, /url: string/);
  assert.match(pendingType, /mimeType: string/);

  const mimeStart = shell.indexOf("function preferredRecorderMime");
  const mimeSelection = shell.slice(mimeStart, mimeStart + 1_300);
  assert.ok(mimeStart > 0);
  assert.ok(
    mimeSelection.indexOf("video/mp4;codecs=avc1") <
      mimeSelection.indexOf("video/webm;codecs=vp8"),
    "MP4/H264 must be preferred when MediaRecorder supports it",
  );
  assert.match(mimeSelection, /baseMimeType === "audio\/mp4"\) return "m4a"/);
  assert.match(mimeSelection, /baseMimeType === "video\/mp4"\) return "mp4"/);

  const startRecordingAt = shell.indexOf("const startMediaRecording = async");
  const startRecording = shell.slice(startRecordingAt, startRecordingAt + 1_100);
  assert.ok(startRecordingAt > 0);
  const postGuard = startRecording.indexOf("selected.canPost === false");
  const capture = startRecording.indexOf("navigator.mediaDevices?.getUserMedia");
  assert.ok(postGuard > 0);
  assert.ok(capture > postGuard, "posting rights must be checked before capture");

  const uploadAt = shell.indexOf("const uploadPendingMedia = async");
  const upload = shell.slice(uploadAt, uploadAt + 7_500);
  assert.ok(uploadAt > 0);
  assert.match(upload, /let mediaUpload = media\.upload/);
  assert.match(upload, /if \(!mediaUpload\)/);
  assert.match(upload, /clientNonce: media\.clientNonce/);
  assert.match(upload, /current\?\.clientNonce === media\.clientNonce/);
  assert.doesNotMatch(upload, /method: "DELETE"/);
  assert.match(upload, /uploadErrorMessage\(/);
  assert.match(shell, /if \(hasPendingUpload\) return "Не удалось отправить"/);
  assert.match(shell, /Проблема с устройством/);
  assert.doesNotMatch(shell, /<strong>Нужен доступ к устройству<\/strong>/);

  const discardAt = shell.indexOf("const discardPendingMedia = useCallback");
  const discard = shell.slice(discardAt, discardAt + 900);
  assert.ok(discardAt > 0);
  assert.match(discard, /media\.upload\?\.id/);
  assert.match(discard, /method: "DELETE"/);
  assert.match(shell, /mediaUploading \|\| selected\.canPost === false/);
  assert.ok(
    (shell.match(/selected\.canPost === false \|\|\s*mediaUploading/g) ?? [])
      .length >= 2,
    "voice and video controls must both be disabled for read-only chats",
  );
});

function assertReadBackoff(shell) {
  const file = ts.createSourceFile("DChatShell.tsx", shell, ts.ScriptTarget.Latest);
  const receipts = [];
  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "markVisibleConversationRead"
    ) {
      receipts.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.equal(receipts.length, 1, "expected one read callback declaration");
  const [declaration] = receipts;
  assert.ok(declaration.getStart(file) > 0);
  const receipt = declaration.getText(file);
  assert.match(shell, /messageId: string; retryAfter: number/);
  assert.match(receipt, /failedReceipt\.retryAfter > Date\.now\(\)/);
  assert.match(receipt, /retryAfter: Date\.now\(\) \+ 7_000\s*,/);
  assert.doesNotMatch(receipt, /setToast\(/);
}

test("read receipts retry after a quiet bounded backoff", async () => {
  assertReadBackoff(await source("app/DChatShell.tsx"));
});

test("read backoff survives LF, CRLF and a longer callback", async () => {
  const shell = await source("app/DChatShell.tsx");
  const lf = shell.replaceAll("\r\n", "\n");
  for (const eol of ["\n", "\r\n"]) {
    const variant = lf.replaceAll("\n", eol);
    assertReadBackoff(variant);
    const padded = variant.replace(
      "retryAfter: Date.now()",
      "/*" + "x".repeat(2_301) + "*/ retryAfter: Date.now()",
    );
    assert.notEqual(padded, variant);
    assertReadBackoff(padded);
  }
});

test("an unrelated retry cannot satisfy a broken read backoff", async () => {
  const shell = await source("app/DChatShell.tsx");
  const retry = "retryAfter: Date.now() + 7_000";
  const broken = shell.replace(retry, "retryAfter: Infinity");
  assert.notEqual(broken, shell);
  const decoy = broken.replace(
    "const loadConversationMessagePage",
    "const unrelated = { " + retry + " };\n  const loadConversationMessagePage",
  );
  assert.notEqual(decoy, broken);
  assert.throws(() => assertReadBackoff(decoy), {
    code: "ERR_ASSERTION",
    actual: /retryAfter: Infinity/,
  });
});

test("files and links are uploaded, listed and opened from conversation history", async () => {
  const [media, route, shell] = await Promise.all([
    source("lib/server/media.ts"),
    source("app/api/conversations/[conversationId]/media/route.ts"),
    source("app/DChatShell.tsx"),
  ]);

  assert.match(media, /export async function listConversationResources/);
  assert.match(media, /requireConversationAccess\(viewer, conversationId, "read"\)/);
  assert.match(media, /INNER JOIN media_objects/);
  assert.match(media, /m\.status IN \('visible', 'edited'\)/);
  assert.doesNotMatch(media, /m\.status <> 'redacted'/);
  assert.match(media, /parsed\.protocol !== "http:"/);
  assert.match(route, /export async function GET/);
  assert.match(route, /listConversationResources\(viewer, conversationId\)/);
  assert.match(shell, /formData\.append\("purpose", "attachment"\)/);
  assert.match(shell, /kind: "file"/);
  assert.match(shell, /message\.attachment\.url/);
  assert.match(shell, /openConversationResources\("files"\)/);
  assert.match(shell, /openConversationResources\("links"\)/);
  assert.match(shell, /async function writeClipboardText/);
});

test("reply, forwarding and media message references are authorized server-side", async () => {
  const [chat, conversationMutations, features, schema, migration] = await Promise.all([
    source("lib/server/chat.ts"),
    source("lib/server/conversation-mutations.ts"),
    source("lib/server/feature-access.ts"),
    source("db/schema.ts"),
    source("drizzle/0004_curvy_squadron_supreme.sql"),
  ]);

  assert.match(chat, /input\.replyToMessageId/);
  assert.match(chat, /input\.forwardedMessageId/);
  assert.match(chat, /FORWARD_SOURCE_NOT_FOUND/);
  assert.match(chat, /FORWARD_FORBIDDEN/);
  assert.match(chat, /MEDIA_FORWARD_REQUIRES_COPY/);
  assert.match(chat, /eq\(mediaObjects\.tenantId, viewer\.tenantId\)/);
  assert.match(chat, /eq\(mediaObjects\.conversationId, conversationId\)/);
  assert.match(chat, /isFeatureEnabled\(viewer\.tenantId, "crm_sync"\)/);
  assert.match(chat, /\.\.\.\(outboxEventId/);
  assert.match(
    conversationMutations,
    /isFeatureEnabled\(viewer\.tenantId, "crm_sync"\)/,
  );
  assert.match(conversationMutations, /\.\.\.\(outboxEventId/);
  assert.match(features, /export async function isFeatureEnabled/);
  assert.match(schema, /"voice", "video"/);
  assert.match(schema, /forwardedFromId: text\("forwarded_from_id"\)/);
  assert.match(schema, /mediaId: text\("media_id"\)/);
  assert.match(
    migration,
    /SELECT "id", "tenant_id", "conversation_id", "sender_id", "kind", "body", "reply_to_id", NULL, NULL,/,
  );
});

test("message reporting and admin mutations enforce RBAC, owner safety and audit", async () => {
  const [moderation, admin, reportRoute, userRoute, chatRoute, flagRoute] =
    await Promise.all([
      source("lib/server/moderation.ts"),
      source("lib/server/admin.ts"),
      source("app/api/messages/[messageId]/report/route.ts"),
      source("app/api/admin/users/[userId]/route.ts"),
      source("app/api/admin/chats/[conversationId]/route.ts"),
      source("app/api/admin/feature-flags/[key]/route.ts"),
    ]);

  assert.match(moderation, /requireConversationAccess\(viewer, message\.conversationId/);
  assert.match(moderation, /SELF_REPORT_FORBIDDEN/);
  assert.match(moderation, /message\.report/);
  assert.match(admin, /requireTenantRole\(viewer, \["owner", "admin"\]\)/);
  assert.match(admin, /SELF_ADMIN_CHANGE_FORBIDDEN/);
  assert.match(admin, /LAST_OWNER_PROTECTED/);
  assert.match(admin, /UPDATE users[\s\S]*OR EXISTS \(/);
  assert.match(admin, /owner_guard\.id <> users\.id/);
  assert.match(admin, /owner_guard\.role = 'owner'/);
  assert.match(admin, /owner_guard\.status = 'active'/);
  assert.match(admin, /Number\(updateResult\.meta\.changes \?\? 0\) !== 1/);
  assert.doesNotMatch(
    admin,
    /SELECT COUNT\(\*\) AS value FROM users WHERE tenant_id = \? AND role = 'owner'/,
  );
  assert.match(admin, /authSessions/);
  assert.match(admin, /admin\.user\.update/);
  assert.match(admin, /admin\.chat\.status/);
  assert.match(admin, /admin\.report\.update/);
  assert.match(admin, /admin\.feature_flag\.update/);
  for (const route of [reportRoute, userRoute, chatRoute, flagRoute]) {
    assert.match(route, /requireSameOriginMutation\(request\)/);
    assert.match(route, /requireViewer\(request\)/);
    assert.match(route, /ensureD1Schema\(\)/);
  }
});

test("legacy meeting records remain migration-compatible without shaping the new chat UI", async () => {
  const [schema, mutation, chat, admin, demo, migration, schemaInit] =
    await Promise.all([
      source("db/schema.ts"),
      source("lib/server/conversation-mutations.ts"),
      source("lib/server/chat.ts"),
      source("lib/server/admin.ts"),
      source("lib/server/demo.ts"),
      source("drizzle/0008_dapper_sunset_bain.sql"),
      source("lib/server/schema-init.ts"),
    ]);

  assert.match(schema, /roomType:\s*text\("room_type"/);
  assert.match(schema, /\["chat",\s*"meeting"\]/);
  assert.match(mutation, /INVALID_ROOM_TYPE/);
  assert.match(
    mutation,
    /kind === "customer" && roomType !== "meeting"/,
  );
  assert.match(mutation, /kind !== "customer" && roomType !== "chat"/);
  assert.match(mutation, /roomType,/);
  assert.match(chat, /roomType:\s*conversation\.roomType/);
  assert.match(admin, /c\.room_type AS roomType/);
  assert.match(demo, /roomType:\s*"meeting"/);
  assert.match(migration, /initializeSchema\(\)/);
  assert.doesNotMatch(migration, /ADD COLUMN `room_type`/);
  assert.doesNotMatch(migration, /DROP TABLE `conversations`/);
  assert.match(schemaInit, /PRAGMA table_info\(conversations\)/);
  assert.match(schemaInit, /ADD COLUMN room_type/);
  assert.match(
    schemaInit,
    /UPDATE conversations SET room_type = 'meeting' WHERE kind = 'customer'/,
  );
});

test("chat owners can remove participants and delete a conversation through guarded APIs", async () => {
  const [shell, mutations, memberRoute, conversationRoute] = await Promise.all([
    source("app/DChatShell.tsx"),
    source("lib/server/conversation-mutations.ts"),
    source("app/api/conversations/[conversationId]/members/route.ts"),
    source("app/api/conversations/[conversationId]/route.ts"),
  ]);

  assert.match(mutations, /export async function removeConversationMember/);
  assert.match(mutations, /conversation\.member\.remove/);
  assert.match(mutations, /export async function deleteConversation/);
  assert.match(mutations, /conversation\.delete/);
  assert.match(mutations, /access\.membership\.role === "owner"/);
  assert.doesNotMatch(mutations, /participant\.accountType === "customer"/);
  assert.doesNotMatch(mutations, /target\.accountType === "customer"/);
  assert.match(memberRoute, /export async function DELETE/);
  assert.match(conversationRoute, /export async function DELETE/);
  for (const route of [memberRoute, conversationRoute]) {
    assert.match(route, /requireSameOriginMutation\(request\)/);
    assert.match(route, /requireViewer\(request\)/);
    assert.match(route, /ensureD1Schema\(\)/);
  }
  assert.match(shell, /deleteSelectedConversation/);
  assert.match(shell, /removeSelectedMember/);
});
