import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("1:1 calls have durable active uniqueness and bounded expiry", async () => {
  const [schema, schemaInit, migration, calls, maintenance] = await Promise.all([
    source("db/schema.ts"),
    source("lib/server/schema-init.ts"),
    source("drizzle/0005_huge_marvex.sql"),
    source("lib/server/calls.ts"),
    source("lib/server/call-maintenance.ts"),
  ]);

  for (const value of [schema, schemaInit, migration]) {
    assert.match(value, /call_participants/);
    assert.match(value, /call_events/);
    assert.match(value, /calls_conversation_active_uidx/);
    assert.match(value, /call_participants_user_active_uidx/);
  }
  assert.match(calls, /RINGING_TTL_MS = 2 \* 60 \* 1_000/);
  assert.match(calls, /ACTIVE_TTL_MS = 4 \* 60 \* 60 \* 1_000/);
  assert.match(calls, /SIGNAL_TTL_MS = 15 \* 60 \* 1_000/);
  assert.match(calls, /cleanupExpiredCallState/);
  assert.match(maintenance, /status = 'expired'/);
  assert.match(calls, /CALL_REQUIRES_ONE_TO_ONE/);
  assert.match(calls, /CALL_PARTICIPANT_BUSY/);
  assert.match(calls, /requestFingerprint/);
  assert.match(calls, /IDEMPOTENCY_KEY_REUSED/);
});

test("call signaling is member scoped, targeted and never copied into audit", async () => {
  const calls = await source("lib/server/calls.ts");

  assert.match(calls, /requireConversationAccess/);
  assert.match(calls, /requireFeatureEnabled\(viewer\.tenantId, "calls"\)/);
  assert.match(calls, /isNull\(callEvents\.toUserId\)/);
  assert.match(calls, /eq\(callEvents\.toUserId, viewer\.id\)/);
  assert.match(calls, /MAX_SIGNAL_EVENTS = 1_000/);
  assert.match(calls, /max: 24_576/);
  assert.match(calls, /payload\.candidate\.length > 8_192/);
  assert.match(calls, /INVALID_SIGNAL_DIRECTION/);
  const auditPosition = calls.indexOf('action: "call.signal.relay"');
  assert.ok(auditPosition > 0);
  const auditBlock = calls.slice(auditPosition, auditPosition + 700);
  assert.match(auditBlock, /payloadBytes/);
  assert.doesNotMatch(auditBlock, /payloadJson|candidate|sdp|credential/);
});

test("TURN credentials are returned only by authenticated start/join flows", async () => {
  const [calls, startRoute, joinRoute] = await Promise.all([
    source("lib/server/calls.ts"),
    source("app/api/conversations/[conversationId]/calls/route.ts"),
    source("app/api/calls/[callId]/join/route.ts"),
  ]);

  assert.match(calls, /DCHAT_TURN_URLS/);
  assert.match(calls, /DCHAT_TURN_USERNAME/);
  assert.match(calls, /DCHAT_TURN_CREDENTIAL/);
  assert.match(calls, /TURN_CONFIG_INVALID/);
  assert.match(calls, /stun:stun\.l\.google\.com:19302/);
  for (const route of [startRoute, joinRoute]) {
    assert.match(route, /requireViewer\(request\)/);
    assert.match(route, /requireSameOriginMutation\(request\)/);
    assert.match(route, /ensureD1Schema\(\)/);
  }
});

test("all call mutations are same-origin and call reads require a viewer", async () => {
  const paths = [
    "app/api/calls/[callId]/signals/route.ts",
    "app/api/calls/[callId]/end/route.ts",
    "app/api/calls/[callId]/join/route.ts",
  ];
  for (const path of paths) {
    const route = await source(path);
    assert.match(route, /requireSameOriginMutation\(request\)/);
    assert.match(route, /requireViewer\(request\)/);
  }
  for (const path of [
    "app/api/calls/active/route.ts",
    "app/api/calls/[callId]/events/route.ts",
  ]) {
    assert.match(await source(path), /requireViewer\(request\)/);
  }
});

test("orphan media cleanup is uploader-only, race-safe and audited", async () => {
  const [media, route] = await Promise.all([
    source("lib/server/media.ts"),
    source("app/api/media/[mediaId]/route.ts"),
  ]);

  assert.match(media, /media\.uploaderId !== viewer\.id/);
  assert.match(media, /requireConversationAccess\(viewer, media\.conversationId, "read"\)/);
  assert.match(media, /NOT EXISTS \([\s\S]+FROM messages/);
  assert.match(media, /MEDIA_ALREADY_ATTACHED/);
  assert.match(media, /media\.delete_orphan/);
  assert.match(route, /export async function DELETE/);
  assert.match(route, /requireSameOriginMutation\(request\)/);
});

test("bootstrap exposes effective server-side feature gates", async () => {
  const [bootstrap, flags] = await Promise.all([
    source("app/api/bootstrap/route.ts"),
    source("lib/server/feature-access.ts"),
  ]);
  assert.match(bootstrap, /getEffectiveFeatureFlags/);
  assert.match(bootstrap, /featureFlags/);
  assert.match(flags, /voice_messages/);
  assert.match(flags, /video_messages/);
  assert.match(flags, /message_forwarding/);
  assert.match(flags, /external_guests/);
  assert.match(flags, /calls/);
});

test("call UI requests media before creating a call and limits calling to real direct chats", async () => {
  const shell = await source("app/DChatShell.tsx");
  const beginPosition = shell.indexOf("const beginCall =");
  const beginCall = shell.slice(beginPosition, beginPosition + 2_500);
  const mediaPosition = beginCall.indexOf("await prepareCallMedia(mode)");
  const startPosition = beginCall.indexOf("/api/conversations/");

  assert.ok(beginPosition > 0);
  assert.ok(mediaPosition > 0);
  assert.ok(startPosition > mediaPosition);
  assert.match(shell, /selected\.kind === "direct"/);
  assert.match(shell, /selectedActiveMembers\.length === 2/);
  assert.match(shell, /navigator\.mediaDevices\.getUserMedia/);
  assert.match(shell, /echoCancellation: true/);
  assert.match(shell, /noiseSuppression: true/);
  assert.match(shell, /acceptIncomingCall/);
});
