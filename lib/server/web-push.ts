const encoder = new TextEncoder();
const WEB_PUSH_RECORD_SIZE = 4096;
const MAX_PUSH_PAYLOAD_BYTES = 3000;
const MAX_ENDPOINT_LENGTH = 2048;
const MAX_TTL_SECONDS = 28 * 24 * 60 * 60;
const DEFAULT_WEB_PUSH_TIMEOUT_MS = 8_000;
const MIN_WEB_PUSH_TIMEOUT_MS = 100;
const MAX_WEB_PUSH_TIMEOUT_MS = 10_000;

const BLOCKED_NOTIFICATION_PATHS = [
  "/api",
  "/auth",
  "/oauth",
  "/logout",
  "/session",
];

export type NormalizedWebPushSubscription = {
  endpoint: string;
  expirationTime: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
};

export type WebPushEnvironment = {
  DCHAT_VAPID_PUBLIC_KEY?: string;
  DCHAT_VAPID_PRIVATE_KEY?: string;
  DCHAT_VAPID_SUBJECT?: string;
};

export type SafePushNotificationInput = {
  kind: "message" | "call" | "system";
  url?: string;
  tag?: string;
  timestamp?: number;
  renotify?: boolean;
  silent?: boolean;
  preview?: boolean;
  title?: string;
  body?: string;
};

export type WebPushSendResult = {
  ok: boolean;
  status: number | null;
  expired: boolean;
  retryable: boolean;
  retryAfter: string | null;
};

export class WebPushValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "WebPushValidationError";
    this.code = code;
  }
}

export function normalizeWebPushSubscription(
  value: unknown,
): NormalizedWebPushSubscription {
  const input = requireRecord(value, "subscription");
  assertKnownFields(input, ["endpoint", "expirationTime", "keys"]);
  const endpoint = normalizePushEndpoint(input.endpoint);
  const expirationTime = normalizeExpirationTime(input.expirationTime);
  const keys = requireRecord(input.keys, "keys");
  assertKnownFields(keys, ["p256dh", "auth"]);
  const p256dh = requireBase64UrlKey(keys.p256dh, "p256dh", 65);
  const auth = requireBase64UrlKey(keys.auth, "auth", 16);
  const publicKey = decodeBase64Url(p256dh);
  if (publicKey[0] !== 0x04) {
    throw new WebPushValidationError(
      "INVALID_P256DH_KEY",
      "p256dh must be an uncompressed P-256 public key.",
    );
  }

  return { endpoint, expirationTime, keys: { p256dh, auth } };
}

export function normalizePushEndpoint(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length < 12 ||
    value.length > MAX_ENDPOINT_LENGTH ||
    value.trim() !== value
  ) {
    throw new WebPushValidationError(
      "INVALID_PUSH_ENDPOINT",
      "The push endpoint is invalid.",
    );
  }

  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    throw new WebPushValidationError(
      "INVALID_PUSH_ENDPOINT",
      "The push endpoint is invalid.",
    );
  }

  const hostname = endpoint.hostname.toLowerCase();
  const blockedHostname =
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".lan") ||
    hostname.endsWith(".home") ||
    hostname.endsWith(".test") ||
    hostname.endsWith(".invalid") ||
    hostname.endsWith(".example") ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(hostname) ||
    hostname.includes(":") ||
    hostname.includes("[") ||
    hostname.includes("]");

  if (
    endpoint.protocol !== "https:" ||
    endpoint.username ||
    endpoint.password ||
    endpoint.hash ||
    (endpoint.port && endpoint.port !== "443") ||
    !hostname ||
    blockedHostname
  ) {
    throw new WebPushValidationError(
      "INVALID_PUSH_ENDPOINT",
      "The push endpoint must be a public HTTPS URL.",
    );
  }

  return endpoint.toString();
}

export function createPrivacySafePushPayload(
  input: SafePushNotificationInput,
): Record<string, unknown> {
  const kind = ["message", "call", "system"].includes(input.kind)
    ? input.kind
    : "system";
  const preview = input.preview === true;
  const payload: Record<string, unknown> = {
    type: kind,
    preview,
    url: normalizeNotificationUrl(input.url),
    tag: normalizeTag(input.tag, kind),
    timestamp:
      typeof input.timestamp === "number" &&
      Number.isFinite(input.timestamp) &&
      input.timestamp > 0
        ? Math.floor(input.timestamp)
        : Date.now(),
    renotify: input.renotify === true,
    silent: input.silent === true,
  };

  if (preview) {
    payload.title = safeText(input.title, "D_Chat", 80);
    payload.body = safeText(input.body, "Новое уведомление", 180);
  }

  return payload;
}

export function resolveVapidConfig(environment: WebPushEnvironment): {
  publicKey: string;
  privateKey: string;
  subject: string;
} {
  const publicKey = normalizeVapidPublicKey(
    environment.DCHAT_VAPID_PUBLIC_KEY?.trim(),
  );
  const privateKey = requireBase64UrlKey(
    environment.DCHAT_VAPID_PRIVATE_KEY?.trim(),
    "DCHAT_VAPID_PRIVATE_KEY",
    32,
  );

  const subject = environment.DCHAT_VAPID_SUBJECT?.trim() ?? "";
  if (!isValidVapidSubject(subject)) {
    throw new WebPushValidationError(
      "INVALID_VAPID_SUBJECT",
      "DCHAT_VAPID_SUBJECT must be a mailto: or HTTPS contact URI.",
    );
  }

  return { publicKey, privateKey, subject };
}

export function normalizeVapidPublicKey(value: unknown): string {
  const publicKey = requireBase64UrlKey(
    typeof value === "string" ? value.trim() : value,
    "DCHAT_VAPID_PUBLIC_KEY",
    65,
  );
  if (decodeBase64Url(publicKey)[0] !== 0x04) {
    throw new WebPushValidationError(
      "INVALID_VAPID_PUBLIC_KEY",
      "DCHAT_VAPID_PUBLIC_KEY must be an uncompressed P-256 public key.",
    );
  }
  return publicKey;
}

export async function sendWebPush(
  subscriptionInput: unknown,
  notification: SafePushNotificationInput,
  environment: WebPushEnvironment,
  options: {
    ttlSeconds?: number;
    urgency?: "very-low" | "low" | "normal" | "high";
    fetchImpl?: typeof fetch;
    now?: number;
    timeoutMs?: number;
  } = {},
): Promise<WebPushSendResult> {
  const subscription = normalizeWebPushSubscription(subscriptionInput);
  const vapid = resolveVapidConfig(environment);
  const ttl = options.ttlSeconds ?? 60 * 60;
  if (!Number.isInteger(ttl) || ttl < 0 || ttl > MAX_TTL_SECONDS) {
    throw new WebPushValidationError(
      "INVALID_WEB_PUSH_TTL",
      `Web Push TTL must be between 0 and ${MAX_TTL_SECONDS} seconds.`,
    );
  }
  const urgency = options.urgency ?? "normal";
  if (!["very-low", "low", "normal", "high"].includes(urgency)) {
    throw new WebPushValidationError(
      "INVALID_WEB_PUSH_URGENCY",
      "Web Push urgency is invalid.",
    );
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_WEB_PUSH_TIMEOUT_MS;
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < MIN_WEB_PUSH_TIMEOUT_MS ||
    timeoutMs > MAX_WEB_PUSH_TIMEOUT_MS
  ) {
    throw new WebPushValidationError(
      "INVALID_WEB_PUSH_TIMEOUT",
      `Web Push timeout must be between ${MIN_WEB_PUSH_TIMEOUT_MS} and ${MAX_WEB_PUSH_TIMEOUT_MS} milliseconds.`,
    );
  }

  const payload = createPrivacySafePushPayload(notification);
  const plaintext = encoder.encode(JSON.stringify(payload));
  if (plaintext.byteLength > MAX_PUSH_PAYLOAD_BYTES) {
    throw new WebPushValidationError(
      "WEB_PUSH_PAYLOAD_TOO_LARGE",
      "The Web Push payload is too large.",
    );
  }

  const encrypted = await encryptPayload(subscription, plaintext);
  const authorization = await createVapidAuthorization(
    subscription.endpoint,
    vapid,
    options.now ?? Date.now(),
  );
  const timeout = createTimeoutSignal(timeoutMs);
  const request = new Request(subscription.endpoint, {
    method: "POST",
    redirect: "error",
    signal: timeout.signal,
    headers: {
      authorization,
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(ttl),
      urgency,
    },
    body: toArrayBuffer(encrypted),
  });

  let response: Response;
  try {
    response = await (options.fetchImpl ?? fetch)(request);
  } catch {
    return {
      ok: false,
      status: null,
      expired: false,
      retryable: true,
      retryAfter: null,
    };
  } finally {
    timeout.cancel();
  }

  const expired = response.status === 404 || response.status === 410;
  return {
    ok: response.ok,
    status: response.status,
    expired,
    retryable:
      !expired &&
      (response.status === 408 ||
        response.status === 429 ||
        response.status >= 500),
    retryAfter: safeRetryAfter(response.headers.get("retry-after")),
  };
}

function createTimeoutSignal(timeoutMs: number): {
  signal: AbortSignal;
  cancel: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    cancel: () => clearTimeout(timer),
  };
}

async function encryptPayload(
  subscription: NormalizedWebPushSubscription,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  const recipientPublic = decodeBase64Url(subscription.keys.p256dh);
  const authSecret = decodeBase64Url(subscription.keys.auth);
  const recipientKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(recipientPublic),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const senderKeyPair = (await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  )) as CryptoKeyPair;
  const senderPublic = new Uint8Array(
    await crypto.subtle.exportKey("raw", senderKeyPair.publicKey),
  );
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: recipientKey },
      senderKeyPair.privateKey,
      256,
    ),
  );
  const keyInfo = concatBytes(
    encoder.encode("WebPush: info\0"),
    recipientPublic,
    senderPublic,
  );
  const inputKeyMaterial = await hkdf(
    sharedSecret,
    authSecret,
    keyInfo,
    32,
  );
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const contentEncryptionKey = await hkdf(
    inputKeyMaterial,
    salt,
    encoder.encode("Content-Encoding: aes128gcm\0"),
    16,
  );
  const nonce = await hkdf(
    inputKeyMaterial,
    salt,
    encoder.encode("Content-Encoding: nonce\0"),
    12,
  );
  const aesKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(contentEncryptionKey),
    "AES-GCM",
    false,
    ["encrypt"],
  );
  const recordPlaintext = concatBytes(plaintext, new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(nonce), tagLength: 128 },
      aesKey,
      toArrayBuffer(recordPlaintext),
    ),
  );
  if (ciphertext.byteLength > WEB_PUSH_RECORD_SIZE) {
    throw new WebPushValidationError(
      "WEB_PUSH_PAYLOAD_TOO_LARGE",
      "The encrypted Web Push payload is too large.",
    );
  }

  const header = new Uint8Array(21 + senderPublic.byteLength);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, WEB_PUSH_RECORD_SIZE, false);
  header[20] = senderPublic.byteLength;
  header.set(senderPublic, 21);
  return concatBytes(header, ciphertext);
}

async function createVapidAuthorization(
  endpoint: string,
  vapid: { publicKey: string; privateKey: string; subject: string },
  now: number,
): Promise<string> {
  const publicBytes = decodeBase64Url(vapid.publicKey);
  const privateBytes = decodeBase64Url(vapid.privateKey);
  const x = encodeBase64Url(publicBytes.slice(1, 33));
  const y = encodeBase64Url(publicBytes.slice(33, 65));
  const key = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x,
      y,
      d: encodeBase64Url(privateBytes),
      ext: false,
      key_ops: ["sign"],
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const header = encodeJsonSegment({ typ: "JWT", alg: "ES256" });
  const claims = encodeJsonSegment({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 60 * 60,
    sub: vapid.subject,
  });
  const unsigned = `${header}.${claims}`;
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      encoder.encode(unsigned),
    ),
  );
  return `vapid t=${unsigned}.${encodeBase64Url(signature)}, k=${vapid.publicKey}`;
}

async function hkdf(
  inputKeyMaterial: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  byteLength: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(inputKeyMaterial),
    "HKDF",
    false,
    ["deriveBits"],
  );
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: toArrayBuffer(salt),
        info: toArrayBuffer(info),
      },
      key,
      byteLength * 8,
    ),
  );
}

function normalizeExpirationTime(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= Date.now() ||
    value > Date.now() + 10 * 365 * 24 * 60 * 60 * 1000
  ) {
    throw new WebPushValidationError(
      "INVALID_PUSH_EXPIRATION",
      "The push subscription expiration is invalid.",
    );
  }
  return value;
}

function normalizeNotificationUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048 || !value.startsWith("/")) {
    return "/";
  }
  try {
    const base = new URL("https://dchat.invalid");
    const parsed = new URL(value, base);
    const pathname = parsed.pathname.toLowerCase();
    const blocked = BLOCKED_NOTIFICATION_PATHS.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );
    if (parsed.origin !== base.origin || value.startsWith("//") || blocked) {
      return "/";
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

function normalizeTag(value: unknown, kind: string): string {
  if (typeof value !== "string") return `dchat-${kind}`;
  const normalized = value.replace(/[^A-Za-z0-9:_-]/gu, "").slice(0, 80);
  return normalized || `dchat-${kind}`;
}

function safeText(
  value: unknown,
  fallback: string,
  maxLength: number,
): string {
  if (typeof value !== "string") return fallback;
  const normalized = value.replace(/\s+/gu, " ").trim();
  return normalized ? normalized.slice(0, maxLength) : fallback;
}

function safeRetryAfter(value: string | null): string | null {
  if (!value || value.length > 100 || /[\r\n]/u.test(value)) return null;
  return value;
}

function isValidVapidSubject(value: string): boolean {
  if (!value || value.length > 320 || /\s/u.test(value)) return false;
  if (/^mailto:[^@]+@[^@]+$/u.test(value)) return true;
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

function requireRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new WebPushValidationError(
      "INVALID_PUSH_SUBSCRIPTION",
      `${field} must be an object.`,
    );
  }
  return value as Record<string, unknown>;
}

function assertKnownFields(
  value: Record<string, unknown>,
  allowed: readonly string[],
): void {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown) {
    throw new WebPushValidationError(
      "UNKNOWN_PUSH_FIELD",
      "The push subscription contains an unsupported field.",
    );
  }
}

function requireBase64UrlKey(
  value: unknown,
  field: string,
  expectedBytes: number,
): string {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]+$/u.test(value) ||
    value.includes("=")
  ) {
    throw new WebPushValidationError(
      "INVALID_BASE64URL_KEY",
      `${field} is invalid.`,
    );
  }
  let decoded: Uint8Array;
  try {
    decoded = decodeBase64Url(value);
  } catch {
    throw new WebPushValidationError(
      "INVALID_BASE64URL_KEY",
      `${field} is invalid.`,
    );
  }
  if (decoded.byteLength !== expectedBytes) {
    throw new WebPushValidationError(
      "INVALID_BASE64URL_KEY",
      `${field} has an invalid length.`,
    );
  }
  return encodeBase64Url(decoded);
}

function decodeBase64Url(value: string): Uint8Array {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(value.replace(/-/gu, "+").replace(/_/gu, "/") + padding);
  const output = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    output[index] = binary.charCodeAt(index);
  }
  return output;
}

function encodeBase64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "");
}

function encodeJsonSegment(value: unknown): string {
  return encodeBase64Url(encoder.encode(JSON.stringify(value)));
}

function concatBytes(...values: Uint8Array[]): Uint8Array {
  const length = values.reduce((total, value) => total + value.byteLength, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const value of values) {
    output.set(value, offset);
    offset += value.byteLength;
  }
  return output;
}

function toArrayBuffer(value: Uint8Array): ArrayBuffer {
  return value.buffer.slice(
    value.byteOffset,
    value.byteOffset + value.byteLength,
  ) as ArrayBuffer;
}
