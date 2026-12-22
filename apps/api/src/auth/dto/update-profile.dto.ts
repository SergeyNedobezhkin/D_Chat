import type { ProfileView, UpdateProfileRequest } from "@d-chat/contracts";
import { BadRequestException } from "@nestjs/common";
import type { User } from "@prisma/client";

function invalid(): never {
  throw new BadRequestException("Invalid profile update");
}

function expiry(value: unknown, now: number) {
  if (value === null || value === "") return null;
  if (typeof value !== "string") return invalid();
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match) return invalid();
  const local = match[1] + "." + (match[2] ?? "").padEnd(3, "0") + "Z";
  const time = Date.parse(value);
  if (!Number.isFinite(time) || time <= now || time > now + 31 * 86400000 ||
      new Date(local).toISOString() !== local) return invalid();
  return new Date(time).toISOString();
}

function choice<const T extends string>(value: unknown, options: readonly T[]): T {
  return options.find(option => option === value) ?? invalid();
}

// Inspect raw JSON before implicit conversion. Only emit explicitly supplied fields.
export function parseProfile(body: unknown, now = Date.now()): UpdateProfileRequest {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length) invalid();
  const data: UpdateProfileRequest = {};
  for (const [field, value] of Object.entries(body)) {
    switch (field) {
      case "presenceState": data.presenceState = choice(value, ["available", "focus", "away", "dnd"]); break;
      case "accentColor": data.accentColor = choice(value, ["sapphire", "emerald", "amethyst", "coral", "champagne"]); break;
      case "profileBadge": data.profileBadge = choice(value, ["none", "expert", "leader", "creator", "trusted"]); break;
      case "statusExpiresAt": data.statusExpiresAt = expiry(value, now); break;
      case "displayName": case "jobTitle": case "bio": case "statusEmoji": case "statusText": {
        if (value !== null && typeof value !== "string") invalid();
        const text = value?.trim() ?? "";
        const max = field === "bio" ? 280 : field === "statusEmoji" ? 16 : 80;
        if (text.length > max || /[\u0000\uD800-\uDFFF]/u.test(text)) invalid();
        if (field === "displayName") {
          if (text.length < 2) invalid();
          data.displayName = text;
        } else data[field] = text || null;
        break;
      }
      default: invalid();
    }
  }
  return data;
}

export function profileView(user: User, now = Date.now()): ProfileView {
  const expired = user.statusExpiresAt && user.statusExpiresAt.getTime() <= now;
  return {
    id: user.id, tenantId: user.tenantId, email: user.email,
    displayName: user.displayName, avatarUrl: user.avatarUrl, roles: user.roles as ProfileView["roles"],
    jobTitle: user.jobTitle, bio: user.bio,
    presenceState: user.presenceState as ProfileView["presenceState"],
    accentColor: user.accentColor as ProfileView["accentColor"],
    profileBadge: user.profileBadge as ProfileView["profileBadge"],
    statusText: expired ? null : user.statusText,
    statusEmoji: expired ? null : user.statusEmoji,
    statusExpiresAt: expired ? null : user.statusExpiresAt?.toISOString() ?? null,
  };
}
