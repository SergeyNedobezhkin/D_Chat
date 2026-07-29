import { getD1Binding } from "@/db";
import type { User } from "@/db/schema";
import { ApiError } from "./http";

export type DirectoryUser = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  jobTitle: string | null;
  presenceState: User["presenceState"];
  statusEmoji: string | null;
  statusText: string | null;
  statusExpiresAt: string | null;
  accentColor: User["accentColor"];
  profileBadge: User["profileBadge"];
  role: User["role"];
  accountType: User["accountType"];
  status: User["status"];
  lastSeenAt: string | null;
};

export async function searchTenantUsers(
  viewer: User,
  query: string,
  limit: number,
): Promise<DirectoryUser[]> {
  if (viewer.accountType !== "internal") {
    throw new ApiError(
      403,
      "DIRECTORY_FORBIDDEN",
      "Customer accounts cannot browse the corporate directory.",
    );
  }

  const normalized = query.trim().toLocaleLowerCase("en-US");
  if (normalized.length > 100) {
    throw new ApiError(400, "INVALID_QUERY", "q must not exceed 100 characters.");
  }
  const boundedLimit = Math.min(Math.max(limit, 1), 50);
  const escaped = normalized.replace(/[\\%_]/g, (value) => `\\${value}`);
  const pattern = `%${escaped}%`;

  const result = await getD1Binding()
    .prepare(
      `SELECT
         id,
         email,
         display_name AS displayName,
         avatar_url AS avatarUrl,
         job_title AS jobTitle,
         presence_state AS presenceState,
         status_emoji AS statusEmoji,
         status_text AS statusText,
         status_expires_at AS statusExpiresAt,
         accent_color AS accentColor,
         profile_badge AS profileBadge,
         role,
         account_type AS accountType,
         status,
         last_seen_at AS lastSeenAt
       FROM users
       WHERE tenant_id = ?
         AND status = 'active'
         AND id <> ?
         AND (
           ? = ''
           OR lower(display_name) LIKE ? ESCAPE '\\'
           OR lower(email) LIKE ? ESCAPE '\\'
         )
       ORDER BY
         CASE WHEN lower(display_name) = ? OR lower(email) = ? THEN 0 ELSE 1 END,
         display_name COLLATE NOCASE,
         id
       LIMIT ?`,
    )
    .bind(
      viewer.tenantId,
      viewer.id,
      normalized,
      pattern,
      pattern,
      normalized,
      normalized,
      boundedLimit,
    )
    .all<DirectoryUser>();

  return result.results;
}
