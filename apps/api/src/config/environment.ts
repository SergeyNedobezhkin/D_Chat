const DEVELOPMENT_ACCESS_SECRET =
  "local-development-access-secret-change-me";

function positiveInteger(
  value: unknown,
  fallback: number,
  name: string,
): number {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function requiredString(
  value: unknown,
  name: string,
  fallback?: string,
): string {
  const resolved = typeof value === "string" && value.trim() ? value : fallback;
  if (!resolved) {
    throw new Error(`${name} is required`);
  }
  return resolved;
}

function allowedOrigins(value: unknown): string {
  const raw = requiredString(value, "APP_ORIGIN", "http://localhost:3000");
  const origins = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  if (origins.length === 0 || origins.includes("*")) {
    throw new Error("APP_ORIGIN must contain explicit HTTP(S) origins");
  }

  for (const origin of origins) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`APP_ORIGIN contains an invalid origin: ${origin}`);
    }
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error(`APP_ORIGIN must contain origins only: ${origin}`);
    }
  }

  return origins.join(",");
}

export function validateEnvironment(
  input: Record<string, unknown>,
): Record<string, unknown> {
  const nodeEnv = requiredString(input.NODE_ENV, "NODE_ENV", "development");
  const accessSecret = requiredString(
    input.JWT_ACCESS_SECRET,
    "JWT_ACCESS_SECRET",
    nodeEnv === "production" ? undefined : DEVELOPMENT_ACCESS_SECRET,
  );

  if (accessSecret.length < 32) {
    throw new Error("JWT_ACCESS_SECRET must contain at least 32 characters");
  }
  if (nodeEnv === "production" && accessSecret === DEVELOPMENT_ACCESS_SECRET) {
    throw new Error("Development JWT secret is forbidden in production");
  }

  return {
    ...input,
    NODE_ENV: nodeEnv,
    PORT: positiveInteger(input.PORT, 3001, "PORT"),
    API_PREFIX: requiredString(input.API_PREFIX, "API_PREFIX", "api/v1"),
    APP_ORIGIN: allowedOrigins(input.APP_ORIGIN),
    DATABASE_URL: requiredString(input.DATABASE_URL, "DATABASE_URL"),
    REDIS_URL: requiredString(
      input.REDIS_URL,
      "REDIS_URL",
      "redis://localhost:6379/0",
    ),
    JWT_ACCESS_SECRET: accessSecret,
    JWT_ISSUER: requiredString(
      input.JWT_ISSUER,
      "JWT_ISSUER",
      "d-chat-api",
    ),
    JWT_AUDIENCE: requiredString(
      input.JWT_AUDIENCE,
      "JWT_AUDIENCE",
      "d-chat-pwa",
    ),
    JWT_ACCESS_TTL_SECONDS: positiveInteger(
      input.JWT_ACCESS_TTL_SECONDS,
      900,
      "JWT_ACCESS_TTL_SECONDS",
    ),
    REFRESH_TOKEN_TTL_DAYS: positiveInteger(
      input.REFRESH_TOKEN_TTL_DAYS,
      30,
      "REFRESH_TOKEN_TTL_DAYS",
    ),
    OUTBOX_POLL_INTERVAL_MS: positiveInteger(
      input.OUTBOX_POLL_INTERVAL_MS,
      1000,
      "OUTBOX_POLL_INTERVAL_MS",
    ),
    OUTBOX_BATCH_SIZE: positiveInteger(
      input.OUTBOX_BATCH_SIZE,
      50,
      "OUTBOX_BATCH_SIZE",
    ),
    OUTBOX_LOCK_TIMEOUT_SECONDS: positiveInteger(
      input.OUTBOX_LOCK_TIMEOUT_SECONDS,
      60,
      "OUTBOX_LOCK_TIMEOUT_SECONDS",
    ),
    RATE_LIMIT_MAX: positiveInteger(
      input.RATE_LIMIT_MAX,
      120,
      "RATE_LIMIT_MAX",
    ),
    RATE_LIMIT_WINDOW_MS: positiveInteger(
      input.RATE_LIMIT_WINDOW_MS,
      60_000,
      "RATE_LIMIT_WINDOW_MS",
    ),
  };
}
