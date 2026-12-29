import { nestBff, realtimeOrigin } from "./nest-bff";
/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { cleanupExpiredCallState } from "../lib/server/call-maintenance";
import { dispatchNotificationOutboxBatch } from "../lib/server/notification-dispatch";
import { getD1Binding } from "../db";

interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  DCHAT_AUTH_SECRET?: string;
  DCHAT_UI_BACKEND?: string;
  DCHAT_PUBLIC_ORIGIN?: string;
  DCHAT_SECURE_COOKIES?: string;
  DCHAT_NEST_ORGANIZATION_SLUG?: string;
  DCHAT_REALTIME_ORIGIN?: string;
  DCHAT_NEST_API_ORIGIN?: string;
  DCHAT_VAPID_PUBLIC_KEY?: string;
  DCHAT_VAPID_PRIVATE_KEY?: string;
  DCHAT_VAPID_SUBJECT?: string;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

interface ScheduledController {
  readonly cron: string;
  readonly scheduledTime: number;
  noRetry(): void;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (env.DCHAT_UI_BACKEND === "nestjs" && url.pathname.startsWith("/api/nest/")) {
      return withSecurityHeaders(await nestBff(request, env), request);
    }

    if (url.pathname === INTERNAL_SCHEDULE_PATH) {
      return withSecurityHeaders(
        await handleInternalScheduledRequest(request, env),
        request,
      );
    }

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      const response = await handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths);
      return withSecurityHeaders(response, request);
    }

    const response = await handler.fetch(request, env, ctx);
    if (response.ok && isNotificationDispatchMutation(request, url)) {
      ctx.waitUntil(
        dispatchNotificationOutboxBatch(getD1Binding(), env).catch(() => {
          console.error("Notification outbox dispatch failed.");
        }),
      );
    }
    return withSecurityHeaders(response, request, env.DCHAT_UI_BACKEND === "nestjs" ? realtimeOrigin(env.DCHAT_REALTIME_ORIGIN) : null);
  },
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      runScheduledMaintenance(env).catch(() => {
        console.error("Scheduled DChat maintenance failed.");
      }),
    );
  },
};

const INTERNAL_SCHEDULE_PATH = "/__dchat_internal_scheduled";
const INTERNAL_SCHEDULE_CONTEXT = "dchat-internal-scheduler-v1";
const INTERNAL_SCHEDULE_HEADER = "x-dchat-scheduler-token";

async function handleInternalScheduledRequest(
  request: Request,
  env: Env,
): Promise<Response> {
  if (
    request.method !== "POST" ||
    !(await hasValidInternalScheduleToken(request, env.DCHAT_AUTH_SECRET))
  ) {
    return new Response(null, {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  }

  try {
    await runScheduledMaintenance(env);
    return new Response(null, {
      status: 204,
      headers: { "cache-control": "no-store" },
    });
  } catch {
    console.error("Internal DChat maintenance failed.");
    return new Response(null, {
      status: 503,
      headers: { "cache-control": "no-store", "retry-after": "60" },
    });
  }
}

async function runScheduledMaintenance(env: Env): Promise<void> {
  // Timeweb routes D1-compatible queries to durable libSQL through
  // getD1Binding(). Using env.DB here would target Wrangler's disposable local
  // database, which intentionally has no schema when remote storage is enabled.
  const database = getD1Binding();
  await Promise.all([
    cleanupExpiredCallState(database, { deleteExpiredEvents: true }),
    dispatchNotificationOutboxBatch(database, env),
  ]);
}

async function hasValidInternalScheduleToken(
  request: Request,
  secret: string | undefined,
): Promise<boolean> {
  const normalizedSecret = secret?.trim() ?? "";
  const provided = request.headers.get(INTERNAL_SCHEDULE_HEADER) ?? "";
  if (new TextEncoder().encode(normalizedSecret).byteLength < 32 || !provided) {
    return false;
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(normalizedSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(INTERNAL_SCHEDULE_CONTEXT),
    ),
  );
  const expected = bytesToBase64Url(signature);
  return timingSafeAsciiEqual(provided, expected);
}

function bytesToBase64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "");
}

function timingSafeAsciiEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

function isNotificationDispatchMutation(
  request: Request,
  url: URL,
): boolean {
  return (
    request.method === "POST" &&
    /^\/api\/conversations\/[^/]+\/(?:messages|calls)$/u.test(url.pathname)
  );
}

function withSecurityHeaders(response: Response, request: Request, socket?: string | null): Response {
  const headers = new Headers(response.headers);
  const requestUrl = new URL(request.url);
  const contentSecurityPolicy = [
    "default-src 'self'",
    "base-uri 'self'",
    "child-src 'none'",
    "connect-src 'self'" + (socket ? " " + socket.replace(/^http/,"ws") + "/socket.io/" : ""),
    "font-src 'self'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "img-src 'self' data: blob:",
    "manifest-src 'self'",
    "media-src 'self' blob:",
    "object-src 'none'",
    // React Server Components currently emit inline bootstrap scripts. Keep
    // inline script elements temporarily, but block inline event handlers and
    // every third-party script origin.
    "script-src 'self' 'unsafe-inline'",
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    "worker-src 'self'",
    "form-action 'self'",
    requestUrl.protocol === "https:" ? "upgrade-insecure-requests" : "",
  ]
    .filter(Boolean)
    .join("; ");

  headers.set("content-security-policy", contentSecurityPolicy);
  headers.set("cross-origin-opener-policy", "same-origin");
  headers.set("cross-origin-resource-policy", "same-origin");
  headers.set(
    "permissions-policy",
    "camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()",
  );
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");

  if (requestUrl.protocol === "https:") {
    headers.set(
      "strict-transport-security",
      "max-age=31536000; includeSubDomains",
    );
  }

  if (headers.get("content-type")?.includes("text/html")) {
    headers.set("cache-control", "private, no-store");
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default worker;
