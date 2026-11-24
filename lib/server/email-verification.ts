import { eq } from "drizzle-orm";
import { getD1Binding, getDb } from "@/db";
import { users, type User } from "@/db/schema";
import { keyedFingerprint, randomToken, sha256Hex } from "./auth-crypto";
import { consumeAuthRateLimit } from "./auth-rate-limit";
import { ApiError, requiredString } from "./http";
import { requireVerificationMail, sendVerificationCode } from "./verification-mail";

export async function issueEmailVerification(request: Request, viewer: User) {
  requireVerificationMail();
  if (viewer.status !== "invited") throw new ApiError(409, "VERIFICATION_UNAVAILABLE", "Подтверждение для этого аккаунта недоступно.");
  await consumeAuthRateLimit(request, { action: "verify-send-email", discriminator: viewer.id, scopeByAddress: false, limit: 1, windowSeconds: 60 });
  await consumeAuthRateLimit(request, { action: "verify-send-ip", limit: 12, windowSeconds: 3600 });
  const d1 = getD1Binding();
  const account = await d1.prepare("SELECT id, password_hash FROM auth_accounts WHERE user_id = ? AND provider = 'local'").bind(viewer.id).first<{ id: string; password_hash: string }>();
  if (!account) throw new ApiError(409, "VERIFICATION_UNAVAILABLE", "Начните регистрацию заново.");
  const challenge = randomToken(32);
  const challengeHash = await sha256Hex(challenge);
  // Rejection sampling avoids modulo bias in the eight-digit code.
  const bytes = new Uint32Array(1);
  do { crypto.getRandomValues(bytes); } while (bytes[0]! >= 4_200_000_000);
  const code = String(bytes[0]! % 100_000_000).padStart(8, "0");
  const codeHash = await keyedFingerprint(`verify-email:${challengeHash}:${code}`);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
  // Only one generation can be outstanding for an account. Bind it to the
  // exact credential, so OAuth activation or credential replacement invalidates it.
  await d1.batch([
    d1.prepare("DELETE FROM email_verifications WHERE user_id = ? OR expires_at <= ?").bind(viewer.id, now),
    d1.prepare("INSERT INTO email_verifications (challenge_hash, user_id, account_id, password_hash, code_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?)").bind(challengeHash, viewer.id, account.id, account.password_hash, codeHash, expiresAt),
  ]);
  try {
    await sendVerificationCode(viewer.email, code, challengeHash);
  } catch (error) {
    await d1.prepare("DELETE FROM email_verifications WHERE challenge_hash = ?").bind(challengeHash).run();
    throw error;
  }
  return { challenge, email: viewer.email, expiresAt, resendAfterSeconds: 60 };
}

export async function verifyEmailCode(request: Request, input: Record<string, unknown>): Promise<User> {
  const challenge = requiredString(input.challenge, "challenge", { min: 43, max: 43 });
  const code = requiredString(input.code, "code", { min: 8, max: 8 });
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || !/^\d{8}$/.test(code)) {
    throw new ApiError(400, "INVALID_VERIFICATION_CODE", "Введите восемь цифр из письма.");
  }
  await consumeAuthRateLimit(request, { action: "verify-code-ip", limit: 30, windowSeconds: 900 });
  const hash = await sha256Hex(challenge);
  const codeHash = await keyedFingerprint(`verify-email:${hash}:${code}`);
  const d1 = getD1Binding();
  const now = new Date().toISOString();
  // Count attempts in persistent storage, not a time bucket an attacker can straddle.
  await d1.prepare("UPDATE email_verifications SET attempts = attempts + 1 WHERE challenge_hash = ? AND consumed_at IS NULL AND expires_at > ?").bind(hash, now).run();
  const results = await d1.batch([
    d1.prepare(`UPDATE users SET status = 'active', updated_at = ?
      WHERE status = 'invited' AND id IN (
        SELECT v.user_id FROM email_verifications v
        JOIN auth_accounts a ON a.id = v.account_id AND a.user_id = v.user_id AND a.provider = 'local' AND a.password_hash = v.password_hash
        JOIN tenants t ON t.id = users.tenant_id AND t.status = 'active'
        WHERE v.challenge_hash = ? AND v.code_hash = ? AND v.attempts <= 5 AND v.consumed_at IS NULL AND v.expires_at > ?
      ) RETURNING id`).bind(now, hash, codeHash, now),
    d1.prepare("UPDATE email_verifications SET consumed_at = ? WHERE challenge_hash = ? AND code_hash = ? AND consumed_at IS NULL").bind(now, hash, codeHash),
  ]);
  const activated = results[0]?.results[0] as { id: string } | undefined;
  if (!activated) throw new ApiError(400, "INVALID_VERIFICATION_CODE", "Код неверный, истёк или уже использован. Запросите новый код.");
  const [viewer] = await getDb().select().from(users).where(eq(users.id, activated.id)).limit(1);
  if (!viewer || viewer.status !== "active") throw new ApiError(403, "ACCOUNT_DISABLED", "Аккаунт недоступен.");
  await d1.prepare("INSERT INTO audit_log (id, tenant_id, actor_id, action, entity_type, entity_id, metadata_json, occurred_at) VALUES (?, ?, ?, 'auth.local.email_verified', 'user', ?, ?, ?)")
    .bind(`audit_${crypto.randomUUID()}`, viewer.tenantId, viewer.id, viewer.id, JSON.stringify({ method: "email-code" }), now).run();
  return viewer;
}
