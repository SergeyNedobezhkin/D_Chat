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

function booleanValue(value: unknown, fallback: boolean, name: string): boolean {
  if (value === undefined) {
    return fallback;
  }
  if (value === true || value === "true") {
    return true;
  }
  if (value === false || value === "false") {
    return false;
  }
  throw new Error(`${name} must be true or false`);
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
  const authSecret = requiredString(
    input.DCHAT_AUTH_SECRET,
    "DCHAT_AUTH_SECRET",
    nodeEnv === "production" ? undefined : accessSecret,
  );

  if (accessSecret.length < 32) {
    throw new Error("JWT_ACCESS_SECRET must contain at least 32 characters");
  }
  if (authSecret.length < 32) {
    throw new Error("DCHAT_AUTH_SECRET must contain at least 32 characters");
  }
  if (nodeEnv === "production" && accessSecret === DEVELOPMENT_ACCESS_SECRET) {
    throw new Error("Development JWT secret is forbidden in production");
  }
  if (nodeEnv === "production" && authSecret === DEVELOPMENT_ACCESS_SECRET) {
    throw new Error("Development authentication secret is forbidden in production");
  }

  const validated = {
    ...input,
    NODE_ENV: nodeEnv,
    DCHAT_VOICE_MESSAGES_ENABLED: booleanValue(input.DCHAT_VOICE_MESSAGES_ENABLED, true, "DCHAT_VOICE_MESSAGES_ENABLED"),
    DCHAT_VIDEO_MESSAGES_ENABLED: booleanValue(input.DCHAT_VIDEO_MESSAGES_ENABLED, true, "DCHAT_VIDEO_MESSAGES_ENABLED"),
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
    DCHAT_AUTH_SECRET: authSecret,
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
    OUTBOX_MAX_ATTEMPTS: positiveInteger(
      input.OUTBOX_MAX_ATTEMPTS,
      10,
      "OUTBOX_MAX_ATTEMPTS",
    ),
    OUTBOX_BASE_BACKOFF_MS: positiveInteger(
      input.OUTBOX_BASE_BACKOFF_MS,
      1_000,
      "OUTBOX_BASE_BACKOFF_MS",
    ),
    OUTBOX_MAX_BACKOFF_MS: positiveInteger(
      input.OUTBOX_MAX_BACKOFF_MS,
      300_000,
      "OUTBOX_MAX_BACKOFF_MS",
    ),
    OUTBOX_PUBLISH_TIMEOUT_MS: positiveInteger(
      input.OUTBOX_PUBLISH_TIMEOUT_MS,
      5_000,
      "OUTBOX_PUBLISH_TIMEOUT_MS",
    ),
    OUTBOX_MAX_IN_FLIGHT: positiveInteger(
      input.OUTBOX_MAX_IN_FLIGHT,
      8,
      "OUTBOX_MAX_IN_FLIGHT",
    ),
    OUTBOX_STREAM_MAX_LENGTH: positiveInteger(
      input.OUTBOX_STREAM_MAX_LENGTH,
      1_000_000,
      "OUTBOX_STREAM_MAX_LENGTH",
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
    SOCKET_IO_ALLOW_POLLING: booleanValue(
      input.SOCKET_IO_ALLOW_POLLING,
      false,
      "SOCKET_IO_ALLOW_POLLING",
    ),
    SOCKET_IO_REDIS_PREFIX: requiredString(
      input.SOCKET_IO_REDIS_PREFIX,
      "SOCKET_IO_REDIS_PREFIX",
      "dchat:socket.io",
    ),
    TENANT_LIMIT_CACHE_TTL_MS: positiveInteger(
      input.TENANT_LIMIT_CACHE_TTL_MS,
      5_000,
      "TENANT_LIMIT_CACHE_TTL_MS",
    ),
    TENANT_LIMIT_MESSAGE_MAX_CHARACTERS: positiveInteger(
      input.TENANT_LIMIT_MESSAGE_MAX_CHARACTERS,
      32_000,
      "TENANT_LIMIT_MESSAGE_MAX_CHARACTERS",
    ),
    TENANT_LIMIT_PAGE_MAX_ITEMS: positiveInteger(
      input.TENANT_LIMIT_PAGE_MAX_ITEMS,
      100,
      "TENANT_LIMIT_PAGE_MAX_ITEMS",
    ),
    TENANT_LIMIT_SOCKET_MESSAGES_PER_MINUTE: positiveInteger(
      input.TENANT_LIMIT_SOCKET_MESSAGES_PER_MINUTE,
      30,
      "TENANT_LIMIT_SOCKET_MESSAGES_PER_MINUTE",
    ),
    TENANT_LIMIT_SOCKET_READS_PER_MINUTE: positiveInteger(
      input.TENANT_LIMIT_SOCKET_READS_PER_MINUTE,
      120,
      "TENANT_LIMIT_SOCKET_READS_PER_MINUTE",
    ),
    TENANT_LIMIT_SOCKET_ROOM_CHANGES_PER_MINUTE: positiveInteger(
      input.TENANT_LIMIT_SOCKET_ROOM_CHANGES_PER_MINUTE,
      30,
      "TENANT_LIMIT_SOCKET_ROOM_CHANGES_PER_MINUTE",
    ),
    TENANT_LIMIT_TYPING_EVENTS_PER_TEN_SECONDS: positiveInteger(
      input.TENANT_LIMIT_TYPING_EVENTS_PER_TEN_SECONDS,
      60,
      "TENANT_LIMIT_TYPING_EVENTS_PER_TEN_SECONDS",
    ),
    TENANT_LIMIT_SOCKET_MAX_IN_FLIGHT: positiveInteger(
      input.TENANT_LIMIT_SOCKET_MAX_IN_FLIGHT,
      8,
      "TENANT_LIMIT_SOCKET_MAX_IN_FLIGHT",
    ),
    TENANT_LIMIT_OUTBOX_MAX_BACKLOG: positiveInteger(
      input.TENANT_LIMIT_OUTBOX_MAX_BACKLOG,
      10_000,
      "TENANT_LIMIT_OUTBOX_MAX_BACKLOG",
    ),
  };
  if (
    validated.OUTBOX_PUBLISH_TIMEOUT_MS >=
    validated.OUTBOX_LOCK_TIMEOUT_SECONDS * 1000
  ) {
    throw new Error(
      "OUTBOX_PUBLISH_TIMEOUT_MS must be shorter than the outbox lock timeout",
    );
  }
  if (validated.OUTBOX_BASE_BACKOFF_MS > validated.OUTBOX_MAX_BACKOFF_MS) {
    throw new Error(
      "OUTBOX_BASE_BACKOFF_MS must not exceed OUTBOX_MAX_BACKOFF_MS",
    );
  }
  return validated;
}
