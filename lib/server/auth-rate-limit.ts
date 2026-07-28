import { getD1Binding } from "@/db";
import { keyedFingerprint } from "./auth-crypto";
import { ApiError } from "./http";
import { getClientAddress } from "./session";

type RateLimitOptions = {
  action: string;
  discriminator?: string;
  scopeByAddress?: boolean;
  limit: number;
  windowSeconds: number;
};

export async function consumeAuthRateLimit(
  request: Request,
  options: RateLimitOptions,
): Promise<void> {
  const now = Date.now();
  const windowStart = Math.floor(now / (options.windowSeconds * 1_000));
  const address = getClientAddress(request);
  const bucketHash = await keyedFingerprint(
    [
      "auth-rate-v1",
      options.action,
      options.scopeByAddress === false ? "all-addresses" : address,
      options.discriminator?.slice(0, 320) ?? "",
    ].join(":"),
  );
  const expiresAt = new Date(
    (windowStart + 2) * options.windowSeconds * 1_000,
  ).toISOString();
  const d1 = getD1Binding();

  await d1
    .prepare("DELETE FROM auth_rate_limits WHERE expires_at <= ?")
    .bind(new Date(now).toISOString())
    .run();
  const result = await d1
    .prepare(
      `INSERT INTO auth_rate_limits (
         bucket_hash, window_start, request_count, expires_at
       ) VALUES (?, ?, 1, ?)
       ON CONFLICT (bucket_hash, window_start)
       DO UPDATE SET request_count = request_count + 1
       RETURNING request_count`,
    )
    .bind(bucketHash, windowStart, expiresAt)
    .first<{ request_count: number }>();

  if (!result || result.request_count > options.limit) {
    const retryAfterSeconds =
      options.windowSeconds -
      Math.floor((now / 1_000) % options.windowSeconds);
    throw new ApiError(
      429,
      "AUTH_RATE_LIMITED",
      "Too many authentication attempts. Try again later.",
      { retryAfterSeconds },
    );
  }
}
