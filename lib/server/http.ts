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

export const JSON_BODY_LIMIT_BYTES = 64 * 1024;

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

  let text: string;
  try {
    text = await readBoundedRequestText(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "INVALID_JSON", "Request body is not valid JSON.");
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Request body is not valid JSON.");
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "INVALID_BODY", "Request body must be an object.");
  }

  return value as Record<string, unknown>;
}

async function readBoundedRequestText(
  request: Request,
  maxBytes: number,
): Promise<string> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await request.body?.cancel().catch(() => undefined);
    throw requestBodyTooLarge(maxBytes);
  }

  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel("Request body too large").catch(() => undefined);
        throw requestBodyTooLarge(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

export async function readMultipartFormData(
  request: Request,
  maxBytes: number,
  createError: () => ApiError,
): Promise<FormData> {
  let bodyLimitError: ApiError | undefined;
  const limitedRequest = await withRequestBodyLimit(request, maxBytes, () => {
    bodyLimitError = createError();
    return bodyLimitError;
  });
  try {
    return await limitedRequest.formData();
  } catch (error) {
    // Chrome sanitizes a failed Request stream to TypeError("Failed to fetch").
    // Preserve the bounded-stream decision as the public API error.
    if (bodyLimitError) throw bodyLimitError;
    throw error;
  }
}

async function withRequestBodyLimit(
  request: Request,
  maxBytes: number,
  createError: () => ApiError,
): Promise<Request> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await request.body?.cancel().catch(() => undefined);
    throw createError();
  }

  if (!request.body) return request;

  let totalBytes = 0;
  const limitedBody = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          controller.error(createError());
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );

  // The Vinext request wrapper is not a native Request in Workers.
  return new Request(request.url, {
    method: request.method,
    headers: { "content-type": request.headers.get("content-type") ?? "" },
    body: limitedBody,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}

function requestBodyTooLarge(maxBytes: number): ApiError {
  return new ApiError(
    413,
    "REQUEST_BODY_TOO_LARGE",
    `Request body must not exceed ${Math.floor(maxBytes / 1024)} KiB.`,
  );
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
