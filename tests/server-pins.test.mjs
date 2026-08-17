import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("pinned topics are member-scoped and expose only a bounded safe summary", async () => {
  const pins = await source("lib/server/conversation-pins.ts");

  assert.match(
    pins,
    /requireConversationAccess\(viewer, conversationId, "read"\)/,
  );
  assert.match(pins, /FROM conversation_pins AS cp/);
  assert.match(pins, /m\.tenant_id = cp\.tenant_id/);
  assert.match(pins, /m\.conversation_id = cp\.conversation_id/);
  assert.match(pins, /m\.id = cp\.message_id/);
  assert.match(pins, /m\.status IN \('visible', 'edited'\)/);
  assert.match(
    pins,
    /WHERE cp\.tenant_id = \? AND cp\.conversation_id = \?/,
  );
  assert.match(pins, /const PIN_BODY_LIMIT = 240/);
  assert.match(pins, /Array\.from\(body\)/);
  assert.match(pins, /sender: \{ displayName: row\.senderDisplayName \}/);

  const publicReturn = pins.slice(
    pins.indexOf("return {", pins.indexOf("async function loadCurrentPin")),
    pins.indexOf("function isVisibleMessageKind"),
  );
  assert.match(publicReturn, /id: row\.messageId/);
  assert.match(publicReturn, /body: truncatePinBody\(row\.body\)/);
  assert.match(publicReturn, /kind: row\.kind/);
  assert.match(publicReturn, /createdAt: row\.createdAt/);
  assert.doesNotMatch(publicReturn, /email|avatarUrl|pinnedBy|senderId/);
});

test("pin mutations enforce channel administration and can-post member rules", async () => {
  const pins = await source("lib/server/conversation-pins.ts");
  const accessStart = pins.indexOf("async function requirePinMutationAccess");
  const accessEnd = pins.indexOf("async function loadCurrentPin", accessStart);
  const access = pins.slice(accessStart, accessEnd);

  assert.ok(accessStart > 0 && accessEnd > accessStart);
  assert.match(access, /access\.conversation\.status !== "active"/);
  assert.match(access, /viewer\.role === "auditor"/);
  assert.match(
    access,
    /viewer\.role === "owner" \|\| viewer\.role === "admin"/,
  );
  assert.match(
    access,
    /access\.membership\.role === "owner" \|\|[\s\S]*access\.membership\.role === "admin"/,
  );
  assert.match(access, /access\.conversation\.kind === "direct"/);
  assert.match(access, /access\.conversation\.kind === "group"/);
  assert.match(access, /access\.membership\.role === "member"/);
  assert.match(access, /access\.membership\.canPost/);
  assert.doesNotMatch(access, /kind === "channel"[\s\S]*canPost/);
  assert.match(access, /"PIN_FORBIDDEN"/);
});

test("pin replacement, unpin and stale cleanup are tenant-safe and audited", async () => {
  const pins = await source("lib/server/conversation-pins.ts");

  assert.match(pins, /validateResourceId\(rawMessageId, "messageId"\)/);
  assert.match(pins, /INSERT INTO conversation_pins/);
  assert.match(pins, /SELECT m\.tenant_id, m\.conversation_id, m\.id/);
  assert.match(pins, /m\.tenant_id = \?/);
  assert.match(pins, /m\.conversation_id = \?/);
  assert.match(pins, /m\.id = \?/);
  assert.match(pins, /ON CONFLICT\(conversation_id\) DO UPDATE SET/);
  assert.match(
    pins,
    /WHERE conversation_pins\.tenant_id = excluded\.tenant_id/,
  );
  assert.match(pins, /'conversation\.pin', 'conversation_pin'/);
  assert.match(pins, /'conversation\.unpin', 'conversation_pin'/);
  assert.match(pins, /JSON\.stringify\(\{ requestId, messageId \}\)/);
  assert.match(
    pins,
    /DELETE FROM conversation_pins[\s\S]*tenant_id = \?[\s\S]*conversation_id = \?[\s\S]*message_id = \?/,
  );
  assert.match(pins, /"PIN_MESSAGE_NOT_FOUND"/);
  assert.match(pins, /A deleted\/redacted message/);
});

test("conversation pin API authenticates reads and origin-checks PUT and DELETE", async () => {
  const route = await source(
    "app/api/conversations/[conversationId]/pin/route.ts",
  );

  assert.match(route, /export async function GET/);
  assert.match(route, /export async function PUT/);
  assert.match(route, /export async function DELETE/);
  assert.equal((route.match(/requireViewer\(request\)/g) ?? []).length, 3);
  assert.equal(
    (route.match(/requireSameOriginMutation\(request\)/g) ?? []).length,
    2,
  );
  assert.equal((route.match(/ensureD1Schema\(\)/g) ?? []).length, 3);
  assert.match(route, /requiredString\(input\.messageId, "messageId"/);
  assert.match(route, /getConversationPin\(viewer, conversationId\)/);
  assert.match(route, /pinConversationMessage\(/);
  assert.match(route, /unpinConversationMessage\(viewer, conversationId, requestId\)/);
  assert.match(route, /pin: null/);
});

test("messenger UI consumes the nullable pin summary and matching mutation contract", async () => {
  const [shell, chat] = await Promise.all([
    source("app/DChatShell.tsx"),
    source("lib/server/chat.ts"),
  ]);

  const typeStart = shell.indexOf("type ConversationPin =");
  const typeEnd = shell.indexOf("type ConversationMediaResource", typeStart);
  const pinType = shell.slice(typeStart, typeEnd);
  assert.ok(typeStart > 0 && typeEnd > typeStart);
  assert.match(pinType, /id: string/);
  assert.match(pinType, /body: string/);
  assert.match(pinType, /sender: \{[\s\S]*displayName: string/);
  assert.match(pinType, /kind: "text" \| "file" \| "voice" \| "video" \| "system"/);
  assert.match(pinType, /createdAt: string/);
  assert.match(pinType, /pinnedAt: string/);

  const loadStart = shell.indexOf(
    "useEffect(() => {",
    shell.indexOf("setPinnedMessagesByChat({})"),
  );
  const updateStart = shell.indexOf("const updatePinnedMessage = async");
  const loadPin = shell.slice(loadStart, updateStart);
  assert.ok(loadStart > 0 && updateStart > loadStart);
  assert.match(
    loadPin,
    /\/api\/conversations\/\$\{encodeURIComponent\(conversationId\)\}\/pin/,
  );
  assert.match(loadPin, /credentials: "same-origin"/);
  assert.match(loadPin, /pin\?: ConversationPin \| null/);
  assert.match(loadPin, /\[conversationId\]: payload\.pin \?\? null/);

  const updateEnd = shell.indexOf("const chooseReply", updateStart);
  const updatePin = shell.slice(updateStart, updateEnd);
  assert.match(updatePin, /method: message \? "PUT" : "DELETE"/);
  assert.match(updatePin, /JSON\.stringify\(\{ messageId: message\.id \}\)/);
  assert.match(updatePin, /pin\?: ConversationPin \| null/);
  assert.match(updatePin, /\[conversationId\]: payload\.pin \?\? null/);
  assert.match(updatePin, /message\.id\.startsWith\("local-"\)/);
  assert.match(updatePin, /message\.status === "pending"/);
  assert.match(updatePin, /message\.status === "failed"/);
  assert.match(shell, /selectedPinnedMessage\.sender\.displayName/);
  const visiblePinActionStart = shell.indexOf(
    "{canManageSelectedPin && (",
    shell.indexOf('className={`reaction-row'),
  );
  const visiblePinActionEnd = shell.indexOf(
    'className="add-reaction"',
    visiblePinActionStart,
  );
  const visiblePinAction = shell.slice(
    visiblePinActionStart,
    visiblePinActionEnd,
  );
  assert.ok(
    visiblePinActionStart > 0 && visiblePinActionEnd > visiblePinActionStart,
  );
  assert.match(visiblePinAction, /canManageSelectedPin/);
  assert.match(visiblePinAction, /selectedPinnedMessage\?\.id === message\.id/);
  assert.match(visiblePinAction, /aria-label=/);
  assert.match(visiblePinAction, /aria-pressed=/);
  assert.match(visiblePinAction, /"Закрепить тему"/);
  assert.match(visiblePinAction, /"Открепить тему"/);
  assert.match(visiblePinAction, /void updatePinnedMessage\(/);
  assert.match(visiblePinAction, /message\.id\.startsWith\("local-"\)/);
  assert.match(visiblePinAction, /message\.status === "pending"/);
  assert.match(visiblePinAction, /message\.status === "failed"/);

  assert.match(chat, /memberRole: membership\.role/);
  assert.match(chat, /MEMBER_PREVIEW_LIMIT = 24/);
  assert.match(shell, /memberRole: conversation\.memberRole/);
  const pinAccessStart = shell.indexOf(
    "const regularMemberCanManageSelectedPin",
  );
  const pinAccessEnd = shell.indexOf(
    "const selectedPinnedMessage",
    pinAccessStart,
  );
  const pinAccess = shell.slice(pinAccessStart, pinAccessEnd);
  assert.ok(pinAccessStart > 0 && pinAccessEnd > pinAccessStart);
  assert.match(pinAccess, /selected\.memberRole === "member"/);
  assert.match(pinAccess, /selected\.canPost === true/);
  assert.doesNotMatch(pinAccess, /selectedViewerMembership/);
});
