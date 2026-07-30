import { ApiError } from "./http";

const PASSWORD_ALGORITHM = "PBKDF2";
const PASSWORD_DIGEST = "SHA-256";
const PASSWORD_ITERATIONS = 600_000;
const PASSWORD_KEY_BYTES = 32;
const AUTH_SECRET_MIN_BYTES = 32;

export function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

export async function sha256Bytes(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return new Uint8Array(digest);
}

export async function sha256Hex(value: string): Promise<string> {
  return [...(await sha256Bytes(value))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function sha256Base64Url(value: string): Promise<string> {
  return encodeBase64Url(await sha256Bytes(value));
}

export async function timingSafeTextEqual(
  left: string,
  right: string,
): Promise<boolean> {
  const [leftDigest, rightDigest] = await Promise.all([
    sha256Bytes(left),
    sha256Bytes(right),
  ]);
  return timingSafeEqual(leftDigest, rightDigest);
}

export async function keyedFingerprint(value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(getAuthSecretBytes()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(value),
  );
  return encodeBase64Url(new Uint8Array(signature));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const derived = await derivePassword(password, salt, PASSWORD_ITERATIONS);
  return [
    "pbkdf2-sha256",
    PASSWORD_ITERATIONS,
    encodeBase64Url(salt),
    encodeBase64Url(derived),
  ].join("$");
}

export async function verifyPassword(
  password: string,
  encodedHash: string,
): Promise<boolean> {
  const [format, iterationText, saltText, expectedText, ...rest] =
    encodedHash.split("$");
  const iterations = Number(iterationText);
  if (
    format !== "pbkdf2-sha256" ||
    rest.length > 0 ||
    !Number.isSafeInteger(iterations) ||
    iterations < 100_000 ||
    iterations > 1_000_000
  ) {
    return false;
  }

  let salt: Uint8Array;
  let expected: Uint8Array;
  try {
    salt = decodeBase64Url(saltText);
    expected = decodeBase64Url(expectedText);
  } catch {
    return false;
  }
  if (salt.byteLength < 16 || expected.byteLength !== PASSWORD_KEY_BYTES) {
    return false;
  }

  const actual = await derivePassword(password, salt, iterations);
  return timingSafeEqual(actual, expected);
}

export async function encryptOAuthVerifier(
  verifier: string,
  additionalData: string,
): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const key = await authEncryptionKey();
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: new TextEncoder().encode(additionalData),
    },
    key,
    new TextEncoder().encode(verifier),
  );
  return `v1.${encodeBase64Url(iv)}.${encodeBase64Url(new Uint8Array(ciphertext))}`;
}

export async function decryptOAuthVerifier(
  encoded: string,
  additionalData: string,
): Promise<string> {
  const [version, ivText, ciphertextText, ...rest] = encoded.split(".");
  if (version !== "v1" || rest.length > 0) {
    throw new ApiError(
      400,
      "OAUTH_FLOW_INVALID",
      "The OAuth authorization flow is invalid.",
    );
  }
  try {
    const plaintext = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(decodeBase64Url(ivText)),
        additionalData: new TextEncoder().encode(additionalData),
      },
      await authEncryptionKey(),
      toArrayBuffer(decodeBase64Url(ciphertextText)),
    );
    return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
  } catch {
    throw new ApiError(
      400,
      "OAUTH_FLOW_INVALID",
      "The OAuth authorization flow is invalid.",
    );
  }
}

export function getAuthSecretBytes(): Uint8Array {
  const value = process.env.DCHAT_AUTH_SECRET ?? "";
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength < AUTH_SECRET_MIN_BYTES) {
    throw new ApiError(
      503,
      "AUTH_NOT_CONFIGURED",
      "App-owned authentication is not configured for this deployment.",
    );
  }
  return bytes;
}

async function derivePassword(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    PASSWORD_ALGORITHM,
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: PASSWORD_ALGORITHM,
      hash: PASSWORD_DIGEST,
      salt: toArrayBuffer(salt),
      iterations,
    },
    material,
    PASSWORD_KEY_BYTES * 8,
  );
  return new Uint8Array(bits);
}

async function authEncryptionKey(): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    toArrayBuffer(getAuthSecretBytes()),
  );
  return crypto.subtle.importKey(
    "raw",
    digest,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}

function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) {
    difference |= left[index]! ^ right[index]!;
  }
  return difference === 0;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new Error("Invalid base64url");
  }
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + padding);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
