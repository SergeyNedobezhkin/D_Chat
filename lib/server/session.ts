import { and, eq } from "drizzle-orm";
import { getD1Binding, getDb } from "@/db";
import { authSessions, tenants, users, type User } from "@/db/schema";
import { keyedFingerprint, randomToken, sha256Hex } from "./auth-crypto";

export const SESSION_COOKIE_NAME = "dchat_session";
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1_000;
const MAX_ACTIVE_SESSIONS = 10;

export async function createAppSession(
  request: Request,
  userId: string,
): Promise<string> {
  const token = randomToken(32);
  const now = new Date();
  const nowIso = now.toISOString();
  const sessionHash = await sha256Hex(token);
  const [userAgentHash, ipHash] = await Promise.all([
    privacyHash(request.headers.get("user-agent")),
    privacyHash(getClientAddress(request)),
  ]);
  const d1 = getD1Binding();

  await revokeAppSession(request);
  await d1
    .prepare(
      `DELETE FROM auth_sessions
       WHERE expires_at <= ? OR revoked_at IS NOT NULL`,
    )
    .bind(nowIso)
    .run();
  await getDb().insert(authSessions).values({
    sessionHash,
    userId,
    userAgentHash,
    ipHash,
    createdAt: nowIso,
    lastSeenAt: nowIso,
    expiresAt: new Date(
      now.getTime() + SESSION_TTL_SECONDS * 1_000,
    ).toISOString(),
  });
  await d1
    .prepare(
      `DELETE FROM auth_sessions
       WHERE user_id = ?
         AND session_hash NOT IN (
           SELECT session_hash
           FROM auth_sessions
           WHERE user_id = ? AND revoked_at IS NULL
           ORDER BY created_at DESC
           LIMIT ?
         )`,
    )
    .bind(userId, userId, MAX_ACTIVE_SESSIONS)
    .run();
  return token;
}

export async function findAppSessionViewer(
  request: Request,
): Promise<User | null> {
  const token = readSessionToken(request);
  if (!token) return null;
  const sessionHash = await sha256Hex(token);
  const [result] = await getDb()
    .select({
      viewer: users,
      tenantStatus: tenants.status,
      session: authSessions,
    })
    .from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .innerJoin(tenants, eq(tenants.id, users.tenantId))
    .where(
      and(
        eq(authSessions.sessionHash, sessionHash),
        eq(users.status, "active"),
        eq(tenants.status, "active"),
      ),
    )
    .limit(1);

  if (
    !result ||
    result.session.revokedAt ||
    Date.parse(result.session.expiresAt) <= Date.now()
  ) {
    return null;
  }

  if (
    Date.now() - Date.parse(result.session.lastSeenAt) >=
    SESSION_TOUCH_INTERVAL_MS
  ) {
    const now = new Date().toISOString();
    await getDb().batch([
      getDb()
        .update(authSessions)
        .set({ lastSeenAt: now })
        .where(eq(authSessions.sessionHash, sessionHash)),
      getDb()
        .update(users)
        .set({ lastSeenAt: now, updatedAt: now })
        .where(eq(users.id, result.viewer.id)),
    ]);
  }

  return result.viewer;
}

export async function revokeAppSession(request: Request): Promise<void> {
  const token = readSessionToken(request);
  if (!token) return;
  const sessionHash = await sha256Hex(token);
  await getDb()
    .update(authSessions)
    .set({ revokedAt: new Date().toISOString() })
    .where(eq(authSessions.sessionHash, sessionHash));
}

export function setSessionCookie(
  response: Response,
  request: Request,
  token: string,
): Response {
  response.headers.append(
    "set-cookie",
    serializeCookie(token, SESSION_TTL_SECONDS, request),
  );
  return response;
}

export function clearSessionCookie(
  response: Response,
  request: Request,
): Response {
  response.headers.append("set-cookie", serializeCookie("", 0, request));
  return response;
}

export function getClientAddress(request: Request): string {
  if (process.env.DCHAT_TRUST_PROXY_HEADERS !== "enabled") {
    return "direct-client";
  }
  const cloudflareAddress = request.headers.get("cf-connecting-ip")?.trim();
  if (cloudflareAddress && cloudflareAddress.length <= 64) {
    return cloudflareAddress;
  }
  const forwarded = request.headers
    .get("x-forwarded-for")
    ?.split(",")[0]
    ?.trim();
  if (forwarded && forwarded.length <= 64) return forwarded;
  return "direct-client";
}

function readSessionToken(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie") ?? "";
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const value = part.slice(separator + 1).trim();
    return /^[A-Za-z0-9_-]{43}$/u.test(value) ? value : null;
  }
  return null;
}

function serializeCookie(
  value: string,
  maxAge: number,
  request: Request,
): string {
  const secure = shouldUseSecureCookies(request) ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function shouldUseSecureCookies(request: Request): boolean {
  const configured = process.env.DCHAT_SECURE_COOKIES;
  if (configured === "true") return true;
  if (configured === "false") return false;
  if (process.env.NODE_ENV === "production") return true;
  const forwardedProtocol =
    process.env.DCHAT_TRUST_PROXY_HEADERS === "enabled"
      ? request.headers.get("x-forwarded-proto")
      : null;
  return forwardedProtocol === "https" || new URL(request.url).protocol === "https:";
}

async function privacyHash(value: string | null): Promise<string | null> {
  if (!value) return null;
  return keyedFingerprint(`session-metadata:${value.slice(0, 512)}`);
}
