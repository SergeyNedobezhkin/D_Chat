import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("file, voice and video uploads are gated before persistence and compensated on DB failure", async () => {
  const media = await source("lib/server/media.ts");
  const uploadStart = media.indexOf("export async function uploadConversationMedia");
  const downloadStart = media.indexOf("export async function downloadMedia");
  const upload = media.slice(uploadStart, downloadStart);

  assert.ok(uploadStart > 0 && downloadStart > uploadStart);
  const access = upload.indexOf(
    'requireConversationAccess(viewer, conversationId, "post")',
  );
  const multipart = upload.indexOf("readMultipartFormData(");
  const objectWrite = upload.indexOf("await bucket.put");
  const databaseWrite = upload.indexOf("db.insert(mediaObjects)");
  assert.ok(access > 0 && multipart > access);
  assert.ok(objectWrite > multipart && databaseWrite > objectWrite);
  assert.match(upload, /purpose === "voice"/);
  assert.match(upload, /requireFeatureEnabled\(viewer\.tenantId, "voice_messages"\)/);
  assert.match(upload, /purpose === "video-message"/);
  assert.match(upload, /requireFeatureEnabled\(viewer\.tenantId, "video_messages"\)/);
  assert.match(media, /"audio\/mp4"/);
  assert.match(media, /"video\/mp4"/);
  assert.match(media, /maxBytes: 25 \* 1024 \* 1024/);
  assert.match(media, /maxBytes: 100 \* 1024 \* 1024/);
  assert.match(upload, /await bucket\.delete\(objectKey\)\.catch/);
});

test("media messages bind an available upload to the same tenant, chat and kind", async () => {
  const chat = await source("lib/server/chat.ts");
  const sendStart = chat.indexOf("export async function sendMessage");
  const readStart = chat.indexOf("export async function markConversationRead");
  const send = chat.slice(sendStart, readStart);

  assert.ok(sendStart > 0 && readStart > sendStart);
  assert.match(send, /eq\(mediaObjects\.id, mediaId\)/);
  assert.match(send, /eq\(mediaObjects\.tenantId, viewer\.tenantId\)/);
  assert.match(send, /eq\(mediaObjects\.conversationId, conversationId\)/);
  assert.match(send, /eq\(mediaObjects\.status, "available"\)/);
  assert.match(send, /mediaMatchesKind\(media\.purpose, kind\)/);
  assert.match(send, /kind !== "text" && !mediaId/);
  assert.match(send, /findMessageByNonce/);
  assert.match(send, /isUniqueConstraintError/);
  assert.match(send, /db\.insert\(notificationOutbox\)\.values\(notificationRows\)/);
});

test("deleted or redacted attachments and foreign orphan uploads cannot be downloaded", async () => {
  const media = await source("lib/server/media.ts");
  const downloadStart = media.indexOf("export async function downloadMedia");
  const downloadEnd = media.indexOf("export async function deleteOrphanMedia", downloadStart);
  const download = media.slice(downloadStart, downloadEnd);

  assert.ok(downloadStart > 0 && downloadEnd > downloadStart);
  assert.match(download, /COUNT\(\*\) AS attachedCount/);
  assert.match(download, /status IN \('visible', 'edited'\)/);
  assert.match(download, /attachedCount > 0 && !hasVisibleMessage/);
  assert.match(download, /attachedCount === 0 && media\.uploaderId !== viewer\.id/);
  assert.match(download, /"MEDIA_NOT_FOUND"/);
  assert.match(
    media,
    /m\.status IN \('visible', 'edited'\)[\s\S]*mo\.status = 'available'/,
  );
});

test("call lifecycle persists ringing, joined and terminal states used by history", async () => {
  const [calls, maintenance] = await Promise.all([
    source("lib/server/calls.ts"),
    source("lib/server/call-maintenance.ts"),
  ]);

  assert.match(calls, /state: userId === viewer\.id \? \("joined" as const\) : \("invited" as const\)/);
  assert.match(calls, /joinedAt: userId === viewer\.id \? now : null/);
  assert.match(calls, /status: "ringing" as const/);
  assert.match(calls, /set\(\{ state: "joined", joinedAt: now, updatedAt: now \}\)/);
  assert.match(calls, /status: "active"/);
  assert.match(calls, /status: "ended"/);
  assert.match(calls, /endedAt: now/);
  assert.match(maintenance, /status = 'expired'/);
  assert.match(maintenance, /ended_at = COALESCE\(ended_at, \?\)/);
  assert.match(maintenance, /state = 'left'/);
});

test("recorder retries preserve upload identity and close active calls on page hide", async () => {
  const shell = await source("app/DChatShell.tsx");

  assert.match(shell, /clientNonce: string/);
  assert.match(shell, /let mediaUpload = media\.upload/);
  assert.match(shell, /clientNonce: media\.clientNonce/);
  assert.match(shell, /recorderFileExtension\(media\.mimeType, media\.kind\)/);
  assert.match(shell, /video\/mp4;codecs=avc1/);
  assert.match(shell, /selected\.canPost === false/);
  assert.match(shell, /addEventListener\("pagehide", endActiveCallOnPageHide\)/);
  assert.match(shell, /keepalive: true/);
});
