import { getD1Binding } from "@/db";
import type { User } from "@/db/schema";
import { validateResourceId } from "./access";
import type { DirectoryUser } from "./directory";
import { ApiError } from "./http";
import { caseFoldSearchSql } from "./search-pattern";

export type ContactUser = DirectoryUser & { isContact: true };

export async function listContacts(
  viewer: User,
  query: string,
  limit: number,
): Promise<ContactUser[]> {
  const normalized = query.trim().toLocaleLowerCase("en-US");
  if (normalized.length > 100) {
    throw new ApiError(400, "INVALID_QUERY", "q must not exceed 100 characters.");
  }
  const boundedLimit = Math.min(Math.max(limit, 1), 100);
  const result = await getD1Binding()
    .prepare(
      `SELECT
         user.id,
         user.email,
         user.display_name AS displayName,
         user.avatar_url AS avatarUrl,
         user.job_title AS jobTitle,
         user.bio,
         user.presence_state AS presenceState,
         user.status_emoji AS statusEmoji,
         user.status_text AS statusText,
         user.status_expires_at AS statusExpiresAt,
         user.accent_color AS accentColor,
         user.profile_badge AS profileBadge,
         user.role,
         user.account_type AS accountType,
         user.status,
         user.last_seen_at AS lastSeenAt,
         1 AS isContact
       FROM contacts AS contact
       INNER JOIN users AS user
         ON user.id = contact.contact_user_id
        AND user.tenant_id = contact.tenant_id
       WHERE contact.tenant_id = ?
         AND contact.owner_user_id = ?
         AND user.status = 'active'
         AND (
           ? = ''
           OR instr(${caseFoldSearchSql("user.display_name", normalized)}, ?) > 0
           OR instr(${caseFoldSearchSql("user.email", normalized)}, ?) > 0
         )
       ORDER BY user.display_name COLLATE NOCASE, user.id
       LIMIT ?`,
    )
    .bind(
      viewer.tenantId,
      viewer.id,
      normalized,
      normalized,
      normalized,
      boundedLimit,
    )
    .all<ContactUser>();
  return result.results;
}

export async function addContact(
  viewer: User,
  rawContactUserId: string,
  requestId: string,
): Promise<ContactUser> {
  const contactUserId = validateResourceId(rawContactUserId, "userId");
  if (contactUserId === viewer.id) {
    throw new ApiError(409, "CONTACT_SELF", "You cannot add yourself as a contact.");
  }
  const db = getD1Binding();
  const target = await db
    .prepare(
      `SELECT
         id, email, display_name AS displayName, avatar_url AS avatarUrl,
         job_title AS jobTitle, bio, presence_state AS presenceState,
         status_emoji AS statusEmoji, status_text AS statusText,
         status_expires_at AS statusExpiresAt, accent_color AS accentColor,
         profile_badge AS profileBadge, role, account_type AS accountType,
         status, last_seen_at AS lastSeenAt
       FROM users
       WHERE tenant_id = ? AND id = ? AND status = 'active'
       LIMIT 1`,
    )
    .bind(viewer.tenantId, contactUserId)
    .first<DirectoryUser>();
  if (!target) {
    throw new ApiError(404, "USER_NOT_FOUND", "The requested active user is unavailable.");
  }
  const now = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO contacts
          (tenant_id, owner_user_id, contact_user_id, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(viewer.tenantId, viewer.id, contactUserId, now),
    db
      .prepare(
        `INSERT INTO audit_log
          (id, tenant_id, actor_id, action, entity_type, entity_id, metadata_json, occurred_at)
         VALUES (?, ?, ?, 'contact.add', 'contact', ?, ?, ?)`,
      )
      .bind(
        `audit_${crypto.randomUUID()}`,
        viewer.tenantId,
        viewer.id,
        `${viewer.id}:${contactUserId}`,
        JSON.stringify({ requestId, contactUserId }),
        now,
      ),
  ]);
  return { ...target, isContact: true };
}

export async function removeContact(
  viewer: User,
  rawContactUserId: string,
  requestId: string,
): Promise<void> {
  const contactUserId = validateResourceId(rawContactUserId, "userId");
  const db = getD1Binding();
  const now = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        `DELETE FROM contacts
         WHERE tenant_id = ? AND owner_user_id = ? AND contact_user_id = ?`,
      )
      .bind(viewer.tenantId, viewer.id, contactUserId),
    db
      .prepare(
        `INSERT INTO audit_log
          (id, tenant_id, actor_id, action, entity_type, entity_id, metadata_json, occurred_at)
         VALUES (?, ?, ?, 'contact.remove', 'contact', ?, ?, ?)`,
      )
      .bind(
        `audit_${crypto.randomUUID()}`,
        viewer.tenantId,
        viewer.id,
        `${viewer.id}:${contactUserId}`,
        JSON.stringify({ requestId, contactUserId }),
        now,
      ),
  ]);
}
