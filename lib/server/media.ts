import { and, eq, inArray } from "drizzle-orm";
import { getD1Binding, getDb, getMediaBinding } from "@/db";
import {
  auditLog,
  mediaObjects,
  messages,
  type MediaObject,
  type User,
} from "@/db/schema";
import { requireConversationAccess, validateResourceId } from "./access";
import { ApiError } from "./http";
import { requireFeatureEnabled } from "./feature-access";

const PURPOSES = ["voice", "video-message", "attachment"] as const;
type MediaPurpose = (typeof PURPOSES)[number];

const MIME_RULES: Record<
  MediaPurpose,
  { allowed: ReadonlySet<string>; maxBytes: number }
> = {
  voice: {
    allowed: new Set([
      "audio/webm",
      "audio/ogg",
      "audio/mpeg",
      "audio/mp4",
      "audio/wav",
    ]),
    maxBytes: 25 * 1024 * 1024,
  },
  "video-message": {
    allowed: new Set(["video/webm", "video/mp4", "video/quicktime"]),
    maxBytes: 100 * 1024 * 1024,
  },
  attachment: {
    allowed: new Set([
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif",
      "application/pdf",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.ms-powerpoint",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "text/plain",
      "text/csv",
      "audio/webm",
      "audio/ogg",
      "audio/mpeg",
      "audio/mp4",
      "video/webm",
      "video/mp4",
    ]),
    maxBytes: 100 * 1024 * 1024,
  },
};

export type PublicMedia = {
  id: string;
  conversationId: string;
  url: string;
  fileName: string;
  mimeType: string;
  size: number;
  purpose: MediaPurpose;
  durationMs: number | null;
  createdAt: string;
};

export type ConversationMediaResource = PublicMedia & {
  messageId: string;
  messageBody: string;
  senderName: string;
  messageCreatedAt: string;
};

export type ConversationLinkResource = {
  messageId: string;
  url: string;
  host: string;
  messageBody: string;
  senderName: string;
  createdAt: string;
};

export async function listConversationResources(
  viewer: User,
  conversationId: string,
): Promise<{
  media: ConversationMediaResource[];
  links: ConversationLinkResource[];
}> {
  await requireConversationAccess(viewer, conversationId, "read");

  const [mediaResult, messageResult] = await Promise.all([
    getD1Binding()
      .prepare(
        `SELECT
           mo.id,
           mo.conversation_id AS conversationId,
           mo.file_name AS fileName,
           mo.mime_type AS mimeType,
           mo.size,
           mo.purpose,
           mo.duration_ms AS durationMs,
           mo.created_at AS createdAt,
           m.id AS messageId,
           m.body AS messageBody,
           m.created_at AS messageCreatedAt,
           u.display_name AS senderName
         FROM messages m
         INNER JOIN media_objects mo
           ON mo.tenant_id = m.tenant_id
          AND mo.id = m.media_id
         INNER JOIN users u
           ON u.tenant_id = m.tenant_id
          AND u.id = m.sender_id
         WHERE m.tenant_id = ?
           AND m.conversation_id = ?
           AND m.status IN ('visible', 'edited')
           AND mo.status = 'available'
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT 200`,
      )
      .bind(viewer.tenantId, conversationId)
      .all<{
        id: string;
        conversationId: string;
        fileName: string;
        mimeType: string;
        size: number;
        purpose: MediaPurpose;
        durationMs: number | null;
        createdAt: string;
        messageId: string;
        messageBody: string;
        messageCreatedAt: string;
        senderName: string;
      }>(),
    getD1Binding()
      .prepare(
        `SELECT
           m.id AS messageId,
           m.body AS messageBody,
           m.created_at AS createdAt,
           u.display_name AS senderName
         FROM messages m
         INNER JOIN users u
           ON u.tenant_id = m.tenant_id
          AND u.id = m.sender_id
         WHERE m.tenant_id = ?
           AND m.conversation_id = ?
           AND m.kind = 'text'
           AND m.status IN ('visible', 'edited')
           AND instr(lower(m.body), 'http') > 0
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT 500`,
      )
      .bind(viewer.tenantId, conversationId)
      .all<{
        messageId: string;
        messageBody: string;
        createdAt: string;
        senderName: string;
      }>(),
  ]);

  const media = mediaResult.results.map((row) => ({
    ...toPublicMedia(row),
    messageId: row.messageId,
    messageBody: row.messageBody,
    senderName: row.senderName,
    messageCreatedAt: row.messageCreatedAt,
  }));
  const links: ConversationLinkResource[] = [];
  const seenLinks = new Set<string>();
  for (const message of messageResult.results) {
    for (const match of message.messageBody.matchAll(/https?:\/\/[^\s<>"'`]+/giu)) {
      const candidate = match[0].replace(/[),.;!?\]}]+$/u, "").slice(0, 2048);
      try {
        const parsed = new URL(candidate);
        if (
          (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
          seenLinks.has(parsed.href)
        ) {
          continue;
        }
        seenLinks.add(parsed.href);
        links.push({
          messageId: message.messageId,
          url: parsed.href,
          host: parsed.hostname,
          messageBody: message.messageBody.slice(0, 240),
          senderName: message.senderName,
          createdAt: message.createdAt,
        });
        if (links.length >= 100) break;
      } catch {
        // Ignore malformed URL-looking text.
      }
    }
    if (links.length >= 100) break;
  }

  return { media, links };
}

export async function uploadConversationMedia(
  viewer: User,
  conversationId: string,
  request: Request,
  requestId: string,
): Promise<PublicMedia> {
  await requireConversationAccess(viewer, conversationId, "post");
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("multipart/form-data;")) {
    throw new ApiError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Upload must use multipart/form-data.",
    );
  }
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > MIME_RULES.attachment.maxBytes + 1024 * 1024
  ) {
    throw new ApiError(413, "UPLOAD_TOO_LARGE", "Upload exceeds 100 MB.");
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ApiError(400, "INVALID_MULTIPART", "Upload body is invalid.");
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new ApiError(400, "FILE_REQUIRED", "Multipart field file is required.");
  }
  const rawPurpose = form.get("purpose");
  const purpose = parsePurpose(
    typeof rawPurpose === "string" ? rawPurpose : "attachment",
  );
  if (purpose === "voice") {
    await requireFeatureEnabled(viewer.tenantId, "voice_messages");
  } else if (purpose === "video-message") {
    await requireFeatureEnabled(viewer.tenantId, "video_messages");
  }
  const mimeType = normalizeMime(file.type);
  const rules = MIME_RULES[purpose];
  if (!rules.allowed.has(mimeType)) {
    throw new ApiError(
      415,
      "MEDIA_TYPE_FORBIDDEN",
      `File type ${mimeType || "unknown"} is not allowed for ${purpose}.`,
    );
  }
  if (file.size < 1 || file.size > rules.maxBytes) {
    throw new ApiError(
      413,
      "UPLOAD_TOO_LARGE",
      `File must contain between 1 byte and ${Math.floor(rules.maxBytes / 1024 / 1024)} MB.`,
    );
  }
  const durationMs = parseDuration(form.get("durationMs"));
  const fileName = sanitizeFileName(file.name);
  const now = new Date().toISOString();
  const mediaId = `media_${crypto.randomUUID()}`;
  const objectKey = [
    "tenants",
    safeKeyPart(viewer.tenantId),
    "conversations",
    safeKeyPart(conversationId),
    `${mediaId}-${safeKeyPart(fileName)}`,
  ].join("/");

  const bucket = getMediaBinding();
  await bucket.put(objectKey, file.stream(), {
    httpMetadata: { contentType: mimeType },
    customMetadata: {
      tenantId: viewer.tenantId,
      conversationId,
      uploaderId: viewer.id,
      mediaId,
    },
  });

  const row = {
    id: mediaId,
    tenantId: viewer.tenantId,
    conversationId,
    uploaderId: viewer.id,
    objectKey,
    fileName,
    mimeType,
    size: file.size,
    purpose,
    durationMs,
    status: "available" as const,
    createdAt: now,
  } satisfies typeof mediaObjects.$inferInsert;
  try {
    const db = getDb();
    await db.batch([
      db.insert(mediaObjects).values(row),
      db.insert(auditLog).values({
        id: `audit_${crypto.randomUUID()}`,
        tenantId: viewer.tenantId,
        actorId: viewer.id,
        action: "media.upload",
        entityType: "media",
        entityId: mediaId,
        conversationId,
        metadataJson: JSON.stringify({
          requestId,
          purpose,
          mimeType,
          size: file.size,
        }),
        occurredAt: now,
      }),
    ]);
  } catch (error) {
    await bucket.delete(objectKey).catch(() => undefined);
    throw error;
  }

  return toPublicMedia(row as MediaObject);
}

export async function downloadMedia(
  viewer: User,
  mediaId: string,
  request: Request,
): Promise<Response> {
  validateResourceId(mediaId, "mediaId");
  const [media] = await getDb()
    .select()
    .from(mediaObjects)
    .where(
      and(
        eq(mediaObjects.id, mediaId),
        eq(mediaObjects.tenantId, viewer.tenantId),
        eq(mediaObjects.status, "available"),
      ),
    )
    .limit(1);
  if (!media) {
    throw new ApiError(404, "MEDIA_NOT_FOUND", "Media not found.");
  }
  await requireConversationAccess(viewer, media.conversationId, "read");

  const attachmentState = await getD1Binding()
    .prepare(
      `SELECT
         COUNT(*) AS attachedCount,
         MAX(CASE WHEN status IN ('visible', 'edited') THEN 1 ELSE 0 END)
           AS hasVisibleMessage
       FROM messages
       WHERE tenant_id = ?
         AND conversation_id = ?
         AND media_id = ?`,
    )
    .bind(viewer.tenantId, media.conversationId, media.id)
    .first<{ attachedCount: number; hasVisibleMessage: number | null }>();
  const attachedCount = Number(attachmentState?.attachedCount ?? 0);
  const hasVisibleMessage = Boolean(attachmentState?.hasVisibleMessage);
  if (
    (attachedCount > 0 && !hasVisibleMessage) ||
    (attachedCount === 0 && media.uploaderId !== viewer.id)
  ) {
    // Redacted/deleted attachments and another member's orphan upload are
    // intentionally indistinguishable from an unknown media identifier.
    throw new ApiError(404, "MEDIA_NOT_FOUND", "Media not found.");
  }

  const rangeHeader = request.headers.get("range");
  const requestedRange = rangeHeader
    ? parseByteRange(rangeHeader, media.size)
    : null;
  const object = await getMediaBinding().get(media.objectKey, {
    ...(requestedRange
      ? {
          range: {
            offset: requestedRange.offset,
            length: requestedRange.length,
          },
        }
      : {}),
  });
  if (!object) {
    throw new ApiError(404, "MEDIA_NOT_FOUND", "Media object is unavailable.");
  }

  const headers = new Headers();
  headers.set("accept-ranges", "bytes");
  headers.set("cache-control", "private, no-store, max-age=0");
  headers.set("content-type", media.mimeType);
  headers.set("x-content-type-options", "nosniff");
  headers.set("content-security-policy", "default-src 'none'; sandbox");
  headers.set(
    "content-disposition",
    `${canRenderInline(media.mimeType) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(media.fileName)}`,
  );

  let status = 200;
  if (requestedRange) {
    status = 206;
    const start = requestedRange.offset;
    const end = start + requestedRange.length - 1;
    headers.set("content-range", `bytes ${start}-${end}/${media.size}`);
    headers.set("content-length", String(requestedRange.length));
  } else {
    headers.set("content-length", String(object.size));
  }
  return new Response(object.body, { status, headers });
}

export async function deleteOrphanMedia(
  viewer: User,
  mediaId: string,
  requestId: string,
): Promise<{
  deleted: true;
  storageDeleted: boolean;
  deduplicated: boolean;
}> {
  validateResourceId(mediaId, "mediaId");
  const [media] = await getDb()
    .select()
    .from(mediaObjects)
    .where(
      and(
        eq(mediaObjects.id, mediaId),
        eq(mediaObjects.tenantId, viewer.tenantId),
      ),
    )
    .limit(1);
  if (!media || media.uploaderId !== viewer.id) {
    throw new ApiError(404, "MEDIA_NOT_FOUND", "Media not found.");
  }
  await requireConversationAccess(viewer, media.conversationId, "read");

  const [linkedMessage] = await getDb()
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, viewer.tenantId),
        eq(messages.mediaId, mediaId),
      ),
    )
    .limit(1);
  if (linkedMessage) {
    throw new ApiError(
      409,
      "MEDIA_ALREADY_ATTACHED",
      "Media attached to a message cannot be deleted as an orphan.",
    );
  }

  const deduplicated = media.status === "deleted";
  const now = new Date().toISOString();
  if (!deduplicated) {
    const result = await getD1Binding()
      .prepare(
        `UPDATE media_objects
         SET status = 'deleted', deleted_at = ?
         WHERE id = ?
           AND tenant_id = ?
           AND uploader_id = ?
           AND status = 'available'
           AND NOT EXISTS (
             SELECT 1
             FROM messages
             WHERE messages.tenant_id = media_objects.tenant_id
               AND messages.media_id = media_objects.id
           )`,
      )
      .bind(now, mediaId, viewer.tenantId, viewer.id)
      .run();
    if (Number(result.meta.changes ?? 0) !== 1) {
      throw new ApiError(
        409,
        "MEDIA_ALREADY_ATTACHED",
        "Media was attached to a message before cleanup completed.",
      );
    }
    await getDb().insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "media.delete_orphan",
      entityType: "media",
      entityId: media.id,
      conversationId: media.conversationId,
      metadataJson: JSON.stringify({
        requestId,
        mimeType: media.mimeType,
        size: media.size,
      }),
      occurredAt: now,
    });
  }

  let storageDeleted = true;
  try {
    await getMediaBinding().delete(media.objectKey);
  } catch (error) {
    storageDeleted = false;
    console.error("D_Chat orphan media object cleanup failed", {
      mediaId,
      error: error instanceof Error ? error.message : "R2 delete failed",
    });
  }
  return { deleted: true, storageDeleted, deduplicated };
}

export async function loadPublicMedia(
  viewer: User,
  ids: string[],
): Promise<Map<string, PublicMedia>> {
  if (ids.length === 0) return new Map();
  const rows = await getDb()
    .select()
    .from(mediaObjects)
    .where(
      and(
        eq(mediaObjects.tenantId, viewer.tenantId),
        eq(mediaObjects.status, "available"),
        inArray(mediaObjects.id, [...new Set(ids)]),
      ),
    );
  return new Map(rows.map((row) => [row.id, toPublicMedia(row)]));
}

export function toPublicMedia(
  media: Pick<
    MediaObject,
    | "id"
    | "conversationId"
    | "fileName"
    | "mimeType"
    | "size"
    | "purpose"
    | "durationMs"
    | "createdAt"
  >,
): PublicMedia {
  return {
    id: media.id,
    conversationId: media.conversationId,
    url: `/api/media/${encodeURIComponent(media.id)}`,
    fileName: media.fileName,
    mimeType: media.mimeType,
    size: media.size,
    purpose: media.purpose,
    durationMs: media.durationMs,
    createdAt: media.createdAt,
  };
}

function parsePurpose(value: string): MediaPurpose {
  if (!PURPOSES.includes(value as MediaPurpose)) {
    throw new ApiError(
      400,
      "INVALID_MEDIA_PURPOSE",
      "purpose must be voice, video-message or attachment.",
    );
  }
  return value as MediaPurpose;
}

function parseDuration(value: FormDataEntryValue | null): number | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{1,9}$/u.test(value)) {
    throw new ApiError(
      400,
      "INVALID_DURATION",
      "durationMs must be a positive integer.",
    );
  }
  const duration = Number(value);
  if (!Number.isSafeInteger(duration) || duration < 1 || duration > 21_600_000) {
    throw new ApiError(
      400,
      "INVALID_DURATION",
      "durationMs must be between 1 and 21600000.",
    );
  }
  return duration;
}

function normalizeMime(value: string): string {
  return value.trim().toLowerCase().split(";", 1)[0] ?? "";
}

function sanitizeFileName(value: string): string {
  const normalized = value
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/gu, "_")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 180);
  return normalized || "attachment";
}

function safeKeyPart(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/gu, "_").slice(0, 180);
}

function canRenderInline(mimeType: string): boolean {
  return (
    mimeType.startsWith("audio/") ||
    mimeType.startsWith("video/") ||
    mimeType.startsWith("image/") ||
    mimeType === "application/pdf" ||
    mimeType === "text/plain"
  );
}

function parseByteRange(
  value: string,
  size: number,
): { offset: number; length: number } {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(value);
  if (!match || (!match[1] && !match[2])) {
    throw new ApiError(416, "INVALID_RANGE", "Range header is invalid.");
  }
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix < 1) {
      throw new ApiError(416, "INVALID_RANGE", "Range header is invalid.");
    }
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }
  const start = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : size - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(requestedEnd) ||
    start < 0 ||
    start >= size ||
    requestedEnd < start
  ) {
    throw new ApiError(416, "INVALID_RANGE", "Requested range is unavailable.");
  }
  const end = Math.min(requestedEnd, size - 1);
  return { offset: start, length: end - start + 1 };
}
