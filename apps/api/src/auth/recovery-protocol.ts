import { createHash, createHmac, randomBytes } from "node:crypto";
import type { User } from "@prisma/client";

type Account = Pick<User, "id" | "tenantId" | "passwordHash" | "tokenVersion" | "email">;
export const purpose = "password-reset";
export const digest = (secret: string) => createHash("sha256").update(secret).digest("hex");
export const recoveryUrl = (origin: string, secret: string) => origin + "/#reset=" + secret;

export function credential(user: Account, key: string, origin: string) {
  return createHmac("sha256", key).update(JSON.stringify([
    purpose, origin, user.tenantId, user.id, user.email, user.tokenVersion, user.passwordHash,
  ])).digest("hex");
}

export function issueRecovery(user: Account, key: string, origin: string) {
  const secret = randomBytes(32).toString("base64url");
  return {
    secret,
    row: {
      tenantId: user.tenantId, userId: user.id, purpose,
      secretHash: digest(secret), credential: credential(user, key, origin),
      expiresAt: new Date(Date.now() + 900_000), sentAt: null, consumedAt: null,
    },
  };
}

export function validReset(secret: unknown, password: unknown) {
  return typeof secret === "string" && /^[\w-]{43}$/.test(secret) &&
    typeof password === "string" && password.trim().length >= 12 &&
    [...password].length >= 12 && [...password].length <= 128;
}

export function publicOrigin(value: unknown, configured: string) {
  if (typeof value !== "string" || !configured.split(",").includes(value)) return false;
  try {
    const url = new URL(value);
    return url.origin === value && (url.protocol === "https:" ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(value));
  } catch {
    return false;
  }
}

export async function mailAccepted(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return false;
  try {
    if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) return false;
    const chunks: Buffer[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) return false;
      chunks.push(Buffer.from(value));
    }
    const result = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)));
    return typeof result?.id === "string" && /^[\w-]{1,128}$/.test(result.id) && !("error" in result);
  } catch {
    return false;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}
