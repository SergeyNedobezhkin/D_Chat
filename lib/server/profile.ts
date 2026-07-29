import { and, eq } from "drizzle-orm";
import { getDb, getMediaBinding } from "@/db";
import { auditLog, users, type User } from "@/db/schema";
import { ApiError, optionalString, requiredString } from "./http";

const PRESENCE_STATES = ["available", "focus", "away", "dnd"] as const;
const ACCENT_COLORS = [
  "sapphire",
  "emerald",
  "amethyst",
  "coral",
  "champagne",
] as const;
const PROFILE_BADGES = [
  "none",
  "expert",
  "leader",
  "creator",
  "trusted",
] as const;
const CHAT_DENSITIES = ["comfortable", "compact"] as const;
const CHAT_WALLPAPERS = [
  "midnight",
  "graphite",
  "aurora",
  "plain",
] as const;
const AVATAR_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);
const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

export type PublicProfile = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  jobTitle: string | null;
  bio: string | null;
  presenceState: User["presenceState"];
  statusEmoji: string | null;
  statusText: string | null;
  statusExpiresAt: string | null;
  accentColor: User["accentColor"];
  profileBadge: User["profileBadge"];
  role: User["role"];
  accountType: User["accountType"];
  settings: {
    chatDensity: User["chatDensity"];
    chatWallpaper: User["chatWallpaper"];
    motionEnabled: boolean;
    enterToSend: boolean;
    showMessagePreview: boolean;
    callNoiseSuppression: boolean;
    callAutoGain: boolean;
    callHdVideo: boolean;
    callMirrorVideo: boolean;
  };
  updatedAt: string;
};

export async function loadViewerProfile(viewer: User): Promise<PublicProfile> {
  const [fresh] = await getDb()
    .select()
    .from(users)
    .where(and(eq(users.tenantId, viewer.tenantId), eq(users.id, viewer.id)))
    .limit(1);
  if (!fresh) {
    throw new ApiError(404, "PROFILE_NOT_FOUND", "Profile was not found.");
  }
  return toPublicProfile(fresh);
}

export async function updateViewerProfile(
  viewer: User,
  input: Record<string, unknown>,
  requestId: string,
): Promise<PublicProfile> {
  const now = new Date().toISOString();
  const patch: Partial<typeof users.$inferInsert> = { updatedAt: now };

  if ("displayName" in input) {
    patch.displayName = requiredString(input.displayName, "displayName", {
      min: 2,
      max: 80,
    });
  }
  if ("jobTitle" in input) {
    patch.jobTitle = optionalString(input.jobTitle, "jobTitle", { max: 80 });
  }
  if ("bio" in input) {
    patch.bio = optionalString(input.bio, "bio", { max: 280 });
  }
  if ("presenceState" in input) {
    patch.presenceState = parseEnum(
      input.presenceState,
      "presenceState",
      PRESENCE_STATES,
    );
  }
  if ("statusEmoji" in input) {
    patch.statusEmoji = optionalString(input.statusEmoji, "statusEmoji", {
      max: 16,
    });
  }
  if ("statusText" in input) {
    patch.statusText = optionalString(input.statusText, "statusText", {
      max: 80,
    });
  }
  if ("statusExpiresAt" in input) {
    patch.statusExpiresAt = parseStatusExpiry(input.statusExpiresAt);
  }
  if ("accentColor" in input) {
    patch.accentColor = parseEnum(
      input.accentColor,
      "accentColor",
      ACCENT_COLORS,
    );
  }
  if ("profileBadge" in input) {
    patch.profileBadge = parseEnum(
      input.profileBadge,
      "profileBadge",
      PROFILE_BADGES,
    );
  }
  if ("chatDensity" in input) {
    patch.chatDensity = parseEnum(
      input.chatDensity,
      "chatDensity",
      CHAT_DENSITIES,
    );
  }
  if ("chatWallpaper" in input) {
    patch.chatWallpaper = parseEnum(
      input.chatWallpaper,
      "chatWallpaper",
      CHAT_WALLPAPERS,
    );
  }
  for (const key of [
    "motionEnabled",
    "enterToSend",
    "showMessagePreview",
    "callNoiseSuppression",
    "callAutoGain",
    "callHdVideo",
    "callMirrorVideo",
  ] as const) {
    if (key in input) patch[key] = parseBoolean(input[key], key);
  }

  const changedFields = Object.keys(patch).filter((key) => key !== "updatedAt");
  if (changedFields.length === 0) {
    throw new ApiError(
      400,
      "PROFILE_PATCH_EMPTY",
      "At least one profile field is required.",
    );
  }

  const db = getDb();
  await db.batch([
    db
      .update(users)
      .set(patch)
      .where(and(eq(users.tenantId, viewer.tenantId), eq(users.id, viewer.id))),
    db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "profile.updated",
      entityType: "user",
      entityId: viewer.id,
      metadataJson: JSON.stringify({ requestId, changedFields }),
      occurredAt: now,
    }),
  ]);
  return loadViewerProfile(viewer);
}

export async function uploadViewerAvatar(
  viewer: User,
  request: Request,
  requestId: string,
): Promise<PublicProfile> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("multipart/form-data;")) {
    throw new ApiError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Avatar upload must use multipart/form-data.",
    );
  }
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > AVATAR_MAX_BYTES + 256 * 1024
  ) {
    throw new ApiError(413, "AVATAR_TOO_LARGE", "Avatar exceeds 5 MB.");
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ApiError(400, "INVALID_MULTIPART", "Avatar body is invalid.");
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new ApiError(400, "FILE_REQUIRED", "Avatar file is required.");
  }
  const mimeType = file.type.trim().toLowerCase().split(";", 1)[0] ?? "";
  if (!AVATAR_MIME_TYPES.has(mimeType)) {
    throw new ApiError(
      415,
      "AVATAR_TYPE_FORBIDDEN",
      "Avatar must be JPEG, PNG, WebP or GIF.",
    );
  }
  if (file.size < 1 || file.size > AVATAR_MAX_BYTES) {
    throw new ApiError(
      413,
      "AVATAR_TOO_LARGE",
      "Avatar must contain between 1 byte and 5 MB.",
    );
  }

  const [current] = await getDb()
    .select({
      avatarObjectKey: users.avatarObjectKey,
    })
    .from(users)
    .where(and(eq(users.tenantId, viewer.tenantId), eq(users.id, viewer.id)))
    .limit(1);
  if (!current) {
    throw new ApiError(404, "PROFILE_NOT_FOUND", "Profile was not found.");
  }

  const extension =
    mimeType === "image/jpeg"
      ? "jpg"
      : mimeType === "image/png"
        ? "png"
        : mimeType === "image/gif"
          ? "gif"
          : "webp";
  const objectKey = [
    "tenants",
    safeKeyPart(viewer.tenantId),
    "profiles",
    safeKeyPart(viewer.id),
    `${crypto.randomUUID()}.${extension}`,
  ].join("/");
  const bucket = getMediaBinding();
  await bucket.put(objectKey, file.stream(), {
    httpMetadata: { contentType: mimeType },
    customMetadata: {
      tenantId: viewer.tenantId,
      userId: viewer.id,
      purpose: "profile-avatar",
    },
  });

  const now = new Date().toISOString();
  try {
    const db = getDb();
    await db.batch([
      db
        .update(users)
        .set({
          avatarObjectKey: objectKey,
          avatarUrl: `/api/users/${encodeURIComponent(viewer.id)}/avatar`,
          updatedAt: now,
        })
        .where(and(eq(users.tenantId, viewer.tenantId), eq(users.id, viewer.id))),
      db.insert(auditLog).values({
        id: `audit_${crypto.randomUUID()}`,
        tenantId: viewer.tenantId,
        actorId: viewer.id,
        action: "profile.avatar.updated",
        entityType: "user",
        entityId: viewer.id,
        metadataJson: JSON.stringify({
          requestId,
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
  if (current.avatarObjectKey && current.avatarObjectKey !== objectKey) {
    await bucket.delete(current.avatarObjectKey).catch(() => undefined);
  }
  return loadViewerProfile(viewer);
}

export async function deleteViewerAvatar(
  viewer: User,
  requestId: string,
): Promise<PublicProfile> {
  const [current] = await getDb()
    .select({ avatarObjectKey: users.avatarObjectKey })
    .from(users)
    .where(and(eq(users.tenantId, viewer.tenantId), eq(users.id, viewer.id)))
    .limit(1);
  if (!current) {
    throw new ApiError(404, "PROFILE_NOT_FOUND", "Profile was not found.");
  }
  const now = new Date().toISOString();
  const db = getDb();
  await db.batch([
    db
      .update(users)
      .set({ avatarObjectKey: null, avatarUrl: null, updatedAt: now })
      .where(and(eq(users.tenantId, viewer.tenantId), eq(users.id, viewer.id))),
    db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "profile.avatar.deleted",
      entityType: "user",
      entityId: viewer.id,
      metadataJson: JSON.stringify({ requestId }),
      occurredAt: now,
    }),
  ]);
  if (current.avatarObjectKey) {
    await getMediaBinding().delete(current.avatarObjectKey).catch(() => undefined);
  }
  return loadViewerProfile(viewer);
}

export async function downloadTenantAvatar(
  viewer: User,
  userId: string,
): Promise<Response> {
  if (!/^[A-Za-z0-9_-]{8,160}$/u.test(userId)) {
    throw new ApiError(400, "INVALID_USER_ID", "User id is invalid.");
  }
  const [target] = await getDb()
    .select({ avatarObjectKey: users.avatarObjectKey })
    .from(users)
    .where(and(eq(users.tenantId, viewer.tenantId), eq(users.id, userId)))
    .limit(1);
  if (!target?.avatarObjectKey) {
    throw new ApiError(404, "AVATAR_NOT_FOUND", "Avatar was not found.");
  }
  const object = await getMediaBinding().get(target.avatarObjectKey);
  if (!object?.body) {
    throw new ApiError(404, "AVATAR_NOT_FOUND", "Avatar was not found.");
  }
  return new Response(object.body, {
    headers: {
      "cache-control": "private, max-age=300",
      "content-disposition": "inline",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-type":
        object.httpMetadata?.contentType ?? "application/octet-stream",
      "x-content-type-options": "nosniff",
    },
  });
}

export function toPublicProfile(user: User): PublicProfile {
  const statusIsCurrent =
    !user.statusExpiresAt ||
    Number.isNaN(Date.parse(user.statusExpiresAt)) ||
    Date.parse(user.statusExpiresAt) > Date.now();
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    jobTitle: user.jobTitle,
    bio: user.bio,
    presenceState: user.presenceState,
    statusEmoji: statusIsCurrent ? user.statusEmoji : null,
    statusText: statusIsCurrent ? user.statusText : null,
    statusExpiresAt: statusIsCurrent ? user.statusExpiresAt : null,
    accentColor: user.accentColor,
    profileBadge: user.profileBadge,
    role: user.role,
    accountType: user.accountType,
    settings: {
      chatDensity: user.chatDensity,
      chatWallpaper: user.chatWallpaper,
      motionEnabled: user.motionEnabled,
      enterToSend: user.enterToSend,
      showMessagePreview: user.showMessagePreview,
      callNoiseSuppression: user.callNoiseSuppression,
      callAutoGain: user.callAutoGain,
      callHdVideo: user.callHdVideo,
      callMirrorVideo: user.callMirrorVideo,
    },
    updatedAt: user.updatedAt,
  };
}

function parseEnum<const T extends readonly string[]>(
  value: unknown,
  field: string,
  allowed: T,
): T[number] {
  if (
    typeof value !== "string" ||
    !allowed.includes(value as T[number])
  ) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      `${field} contains an unsupported value.`,
    );
  }
  return value as T[number];
}

function parseBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new ApiError(400, "INVALID_FIELD", `${field} must be a boolean.`);
  }
  return value;
}

function parseStatusExpiry(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      "statusExpiresAt must be an ISO date or null.",
    );
  }
  const timestamp = Date.parse(value);
  const maximum = Date.now() + 31 * 24 * 60 * 60 * 1000;
  if (!Number.isFinite(timestamp) || timestamp <= Date.now() || timestamp > maximum) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      "statusExpiresAt must be within the next 31 days.",
    );
  }
  return new Date(timestamp).toISOString();
}

function safeKeyPart(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/gu, "_").slice(0, 180);
}
