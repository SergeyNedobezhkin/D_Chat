export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function apiJson(
  body: unknown,
  init?: ResponseInit,
): Response {
  const headers = new Headers(init?.headers);
  headers.set("cache-control", "no-store");
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("x-content-type-options", "nosniff");

  return new Response(JSON.stringify(body), {
    ...init,
    headers,
  });
}

export function apiErrorResponse(error: unknown, requestId?: string): Response {
  if (error instanceof ApiError) {
    return apiJson(
      {
        requestId: requestId ?? null,
        cursor: null,
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      },
      { status: error.status },
    );
  }

  const message = error instanceof Error ? error.message : "Unexpected error";
  const unavailable =
    message.includes("D1 binding") ||
    message.includes("no such table") ||
    message.includes("database is unavailable");

  console.error("D_Chat API error", error);

  return apiJson(
    {
      requestId: requestId ?? null,
      cursor: null,
      error: {
        code: unavailable ? "DATABASE_UNAVAILABLE" : "INTERNAL_ERROR",
        message: unavailable
          ? "The chat database is not available yet."
          : "The request could not be completed.",
      },
    },
    { status: unavailable ? 503 : 500 },
  );
}

export function requestIdFor(request: Request): string {
  const edgeId = request.headers.get("cf-ray")?.trim();
  if (edgeId && /^[A-Za-z0-9-]{6,80}$/.test(edgeId)) {
    return edgeId;
  }
  return crypto.randomUUID();
}

export function getCanonicalPublicOrigin(request: Request): string {
  const configured = process.env.DCHAT_PUBLIC_ORIGIN?.trim();
  if (configured) {
    return parseApplicationOrigin(configured, {
      status: 503,
      code: "PUBLIC_ORIGIN_INVALID",
      message:
        "DCHAT_PUBLIC_ORIGIN must be an HTTPS origin (HTTP is allowed only for localhost).",
    });
  }
  return getObservedRequestOrigin(request);
}

export function getObservedRequestOrigin(request: Request): string {
  if (process.env.DCHAT_TRUST_PROXY_HEADERS !== "enabled") {
    return parseObservedRequestUrl(request.url);
  }

  const protocol = singleForwardedValue(
    request.headers.get("x-forwarded-proto"),
  );
  const host = singleForwardedValue(request.headers.get("x-forwarded-host"));
  if (
    !protocol ||
    !host ||
    !/^(?:https?|wss?)$/u.test(protocol) ||
    /[\s/@\\]/u.test(host)
  ) {
    throw new ApiError(
      400,
      "PROXY_ORIGIN_INVALID",
      "The trusted proxy did not supply a valid request origin.",
    );
  }

  const httpProtocol =
    protocol === "wss" ? "https" : protocol === "ws" ? "http" : protocol;
  const candidate = `${httpProtocol}://${host}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ApiError(
      400,
      "PROXY_ORIGIN_INVALID",
      "The trusted proxy did not supply a valid request origin.",
    );
  }
  if (parsed.origin !== candidate || parsed.pathname !== "/") {
    throw new ApiError(
      400,
      "PROXY_ORIGIN_INVALID",
      "The trusted proxy did not supply a valid request origin.",
    );
  }
  return parsed.origin;
}

export function requireSameOriginMutation(request: Request): void {
  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite === "cross-site") {
    throw new ApiError(
      403,
      "CROSS_SITE_REQUEST",
      "Cross-site write requests are not allowed.",
    );
  }

  const origin = request.headers.get("origin");
  if (!origin) {
    // Non-browser service clients may omit Origin. Their identity must still be
    // injected by the trusted edge; the public app never trusts a client JWT.
    return;
  }

  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    throw new ApiError(
      403,
      "INVALID_ORIGIN",
      "The request origin is invalid.",
    );
  }

  if (
    originUrl.origin !== origin ||
    (originUrl.protocol !== "https:" && originUrl.protocol !== "http:")
  ) {
    throw new ApiError(
      403,
      "INVALID_ORIGIN",
      "The request origin is invalid.",
    );
  }

  const canonicalOrigin = getCanonicalPublicOrigin(request);
  const trustedProxySameOrigin =
    process.env.DCHAT_TRUST_PROXY_HEADERS === "enabled" &&
    Boolean(process.env.DCHAT_PUBLIC_ORIGIN?.trim()) &&
    fetchSite === "same-origin";

  if (originUrl.origin !== canonicalOrigin && !trustedProxySameOrigin) {
    throw new ApiError(
      403,
      "ORIGIN_FORBIDDEN",
      "The request origin does not match D_Chat.",
    );
  }
}

export async function readJsonObject(request: Request): Promise<
  Record<string, unknown>
> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) {
    throw new ApiError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/json.",
    );
  }

  let value: unknown;
  try {
    value = await request.json();
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Request body is not valid JSON.");
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "INVALID_BODY", "Request body must be an object.");
  }

  return value as Record<string, unknown>;
}

function parseApplicationOrigin(
  value: string,
  error: { status: number; code: string; message: string },
): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ApiError(error.status, error.code, error.message);
  }

  const normalizedInput = value.endsWith("/") ? value.slice(0, -1) : value;
  const localHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  if (
    parsed.origin !== normalizedInput ||
    (parsed.protocol !== "https:" && !localHttp)
  ) {
    throw new ApiError(error.status, error.code, error.message);
  }
  return parsed.origin;
}

function parseObservedRequestUrl(value: string): string {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("unsupported protocol");
    }
    return parsed.origin;
  } catch {
    throw new ApiError(
      400,
      "REQUEST_ORIGIN_INVALID",
      "The request URL does not contain a valid HTTP origin.",
    );
  }
}

function singleForwardedValue(value: string | null): string | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized.includes(",")) return null;
  return normalized;
}

export function requiredString(
  value: unknown,
  field: string,
  options: { min?: number; max: number; trim?: boolean },
): string {
  if (typeof value !== "string") {
    throw new ApiError(400, "INVALID_FIELD", `${field} must be a string.`);
  }

  const normalized = options.trim === false ? value : value.trim();
  const min = options.min ?? 1;
  if (normalized.length < min || normalized.length > options.max) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      `${field} must contain between ${min} and ${options.max} characters.`,
    );
  }

  return normalized;
}

export function optionalString(
  value: unknown,
  field: string,
  options: { max: number; pattern?: RegExp; trim?: boolean },
): string | null {
  if (value === undefined || value === null || value === "") return null;
  const normalized = requiredString(value, field, {
    min: 1,
    max: options.max,
    trim: options.trim,
  });
  if (options.pattern && !options.pattern.test(normalized)) {
    throw new ApiError(400, "INVALID_FIELD", `${field} has an invalid format.`);
  }
  return normalized;
}
