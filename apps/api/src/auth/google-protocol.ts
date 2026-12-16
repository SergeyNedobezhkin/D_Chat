import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  randomBytes,
  verify,
} from "node:crypto";
import type { OAuthFlow } from "@prisma/client";

export const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const random = () => randomBytes(32).toString("base64url");


export function googleConfig(env: Record<string, string | undefined>) {
  return providerConfig(env, "google");
}

export function githubConfig(env: Record<string, string | undefined>) {
  return providerConfig(env, "github");
}

function providerConfig(env: Record<string, string | undefined>, provider: "google" | "github") {
  const prefix = "DCHAT_NEST_" + provider.toUpperCase();
  const callbackPath = "/api/nest/auth/oauth/" + provider + "/callback";
  const id = env[prefix + "_CLIENT_ID"];
  const secret = env[prefix + "_CLIENT_SECRET"];
  const callback = env[prefix + "_CALLBACK"];
  if (
    !id ||
    id.length > 255 ||
    (provider === "github"
      ? id.length < 8 || !/^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*$/.test(id)
      : !/^[0-9]+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(id)) ||
    !secret ||
    !/^[\w.-]{8,256}$/.test(secret) ||
    !callback ||
    callback.length > 512
  )
    return null;
  try {
    const { origin, protocol } = new URL(callback);
    if (
      callback !== origin + callbackPath ||
      !env.APP_ORIGIN?.split(",").includes(origin) ||
      (protocol !== "https:" && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
    )
      return null;
    const policy = env.DCHAT_REGISTRATION_APPROVAL ?? "automatic";
    if (!["automatic", "required"].includes(policy)) return null;
    return { id, secret, callback, policy };
  } catch {
    return null;
  }
}
type Config = NonNullable<ReturnType<typeof googleConfig>>;

export function localPath(value: unknown) {
  return typeof value === "string" &&
    value.length <= 512 &&
    /^\/(?!api(?:\/|$))[\w-]+(?:\/[\w-]+)*\/?$/i.test(value)
    ? value
    : "/";
}

function key(secret: string, provider: string) {
  return createHash("sha256")
    .update("dchat:" + provider + ":flow:v1:" + secret)
    .digest();
}
function context(row: Omit<OAuthFlow, "verifier">) {
  return Buffer.from(
    JSON.stringify([
      row.provider,
      row.tenantId,
      row.stateHash,
      row.nonceHash,
      row.bindingHash,
      row.callback,
      row.returnTo,
      row.expiresAt.toISOString(),
    ]),
  );
}

export function createGoogleFlow(config: Config, secret: string, tenantId: string, target: unknown) {
  return createFlow(config, secret, tenantId, target, "google");
}

export function createGitHubFlow(config: Config, secret: string, tenantId: string, target: unknown) {
  return createFlow(config, secret, tenantId, target, "github");
}

function createFlow(config: Config, secret: string, tenantId: string, target: unknown, provider: "google" | "github") {
  const state = random(),
    binding = random(),
    nonce = provider === "google" ? random() : undefined,
    verifier = random();
  const data = {
    tenantId,
    provider,
    callback: config.callback,
    returnTo: localPath(target),
    stateHash: digest(state),
    // GitHub uses this required column for the PKCE S256 digest, never an OIDC nonce.
    nonceHash: digest(nonce ?? verifier),
    bindingHash: digest(binding),
    expiresAt: new Date(Date.now() + 600_000),
  };
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret, provider), iv);
  cipher.setAAD(context(data));
  const sealed = Buffer.concat([
    iv,
    cipher.update(verifier),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
  const url = new URL(provider === "github" ? "https://github.com/login/oauth/authorize" : "https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: config.id,
    redirect_uri: config.callback,
    response_type: "code",
    scope: nonce ? "openid email profile" : "read:user user:email",
    state,
    ...(nonce ? { nonce } : {}),
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  }).toString();
  return { state, binding, authorization: url.href, row: { ...data, verifier: sealed } };
}

export function openVerifier(row: OAuthFlow, secret: string) {
  const bytes = Buffer.from(row.verifier, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key(secret, row.provider), bytes.subarray(0, 12));
  decipher.setAAD(context(row));
  decipher.setAuthTag(bytes.subarray(-16));
  const verifier = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString();
  if (row.provider === "github" && digest(verifier) !== row.nonceHash) throw new Error("Invalid PKCE");
  return verifier;
}

function invalid(): never {
  throw new Error("Google response rejected");
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

export async function readGoogle(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) invalid();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    if (
      response.status !== 200 ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")
    )
      invalid();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) invalid();
      chunks.push(Buffer.from(value));
    }
    return object(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks))));
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export function verifiedProfile(profile: Record<string, unknown>, sub: unknown) {
  const { email, email_verified, name } = profile;
  if (
    typeof sub !== "string" ||
    !/^[\x21-\x7e]{1,255}$/.test(sub) ||
    profile.sub !== sub ||
    email_verified !== true ||
    typeof email !== "string" ||
    email.length > 320 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
  )
    invalid();
  const normalized = email.trim().toLowerCase();
  const displayName = typeof name === "string" && name.trim() ? name.trim() : normalized.split("@")[0]!;
  return { sub, email: normalized, displayName: [...displayName].slice(0, 160).join("") };
}

export async function exchangeGoogle(config: Config, code: string, verifier: string, nonceHash: string) {
  const signal = AbortSignal.timeout(8000);
  const request = async (endpoint: string, init: RequestInit = {}) =>
    readGoogle(await fetch(endpoint, { ...init, signal, redirect: "error" }));
  const token = await request("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: config.id,
      client_secret: config.secret,
      code,
      code_verifier: verifier,
      redirect_uri: config.callback,
      grant_type: "authorization_code",
    }),
  });
  const jwt = token.id_token,
    access = token.access_token;
  if (
    typeof jwt !== "string" ||
    jwt.length > 16384 ||
    typeof access !== "string" ||
    !/^[\w.~+/-]+=*$/.test(access) ||
    access.length > 4096 ||
    token.token_type !== "Bearer"
  )
    invalid();
  const [header, payload, signature, ...rest] = jwt.split(".");
  if (!header || !payload || !signature || rest.length || !/^[\w.-]+$/.test(jwt)) invalid();
  const meta = object(JSON.parse(Buffer.from(header, "base64url").toString()));
  if (meta.alg !== "RS256" || typeof meta.kid !== "string" || !meta.kid) invalid();
  const { keys } = await request("https://www.googleapis.com/oauth2/v3/certs");
  if (!Array.isArray(keys)) invalid();
  const jwk = object(
    keys.find((k) => k?.kid === meta.kid && k.kty === "RSA" && k.alg === "RS256" && k.use === "sig"),
  );
  if (typeof jwk.n !== "string" || typeof jwk.e !== "string") invalid();
  const publicKey = createPublicKey({ format: "jwk", key: { kty: "RSA", n: jwk.n, e: jwk.e } });
  if (
    !verify(
      "RSA-SHA256",
      Buffer.from(header + "." + payload),
      publicKey,
      Buffer.from(signature, "base64url"),
    )
  )
    invalid();
  const claims = object(JSON.parse(Buffer.from(payload, "base64url").toString()));
  if (
    (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") ||
    claims.aud !== config.id ||
    (claims.azp !== undefined && claims.azp !== config.id) ||
    typeof claims.exp !== "number" ||
    claims.exp <= Date.now() / 1000 ||
    typeof claims.nonce !== "string" ||
    digest(claims.nonce) !== nonceHash
  )
    invalid();
  const profile = await request("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { authorization: "Bearer " + access },
  });
  return verifiedProfile(profile, claims.sub);
}

export const googleLimit = { max: 120, timeWindow: 60_000, groupId: "google-preview" };

export const githubLimit = { ...googleLimit, groupId: "github-preview" };

export function admission(
  tenantId: string,
  matches: { tenantId: string; status: string }[],
  required: boolean,
) {
  const match = matches[0];
  if (!match) return required ? "pending" : "register";
  if (matches.length > 1 || match.tenantId !== tenantId) return "conflict";
  return match.status === "ACTIVE" ? "link" : "denied";
}
