import { and, eq, lte } from "drizzle-orm";
import { getD1Binding, getDb } from "@/db";
import {
  auditLog,
  authAccounts,
  oauthFlows,
  tenants,
  users,
  type User,
} from "@/db/schema";
import {
  decryptOAuthVerifier,
  encryptOAuthVerifier,
  randomToken,
  sha256Base64Url,
  sha256Hex,
} from "./auth-crypto";
import { normalizeIdentityEmail } from "./auth";
import { consumeAuthRateLimit } from "./auth-rate-limit";
import {
  ApiError,
  getCanonicalPublicOrigin,
  getObservedRequestOrigin,
} from "./http";
import { isUniqueConstraintError } from "./idempotency";
import { shouldUseSecureCookies } from "./session";
import {
  isRegistrationApprovalRequired,
  resolveRegistrationTenant,
} from "./registration";

export const OAUTH_PROVIDERS = ["github", "google"] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

type OAuthConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

type ExternalIdentity = {
  subject: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
};

export function parseOAuthProvider(value: string): OAuthProvider {
  if (!OAUTH_PROVIDERS.includes(value as OAuthProvider)) {
    throw new ApiError(
      404,
      "OAUTH_PROVIDER_NOT_FOUND",
      "This OAuth provider is not supported.",
    );
  }
  return value as OAuthProvider;
}

export function getAuthProviderAvailability(): {
  local: boolean;
  github: boolean;
  google: boolean;
} {
  const secretReady =
    new TextEncoder().encode(process.env.DCHAT_AUTH_SECRET ?? "").byteLength >=
    32;
  return {
    local: secretReady,
    github:
      secretReady &&
      Boolean(
        process.env.DCHAT_GITHUB_CLIENT_ID &&
          process.env.DCHAT_GITHUB_CLIENT_SECRET,
      ),
    google:
      secretReady &&
      Boolean(
        process.env.DCHAT_GOOGLE_CLIENT_ID &&
          process.env.DCHAT_GOOGLE_CLIENT_SECRET,
      ),
  };
}

export async function beginOAuthFlow(
  request: Request,
  provider: OAuthProvider,
  returnToValue: string | null,
): Promise<{ authorizationUrl: string; state: string }> {
  const config = getOAuthConfig(provider, request);
  await consumeAuthRateLimit(request, {
    action: `oauth-start-${provider}`,
    limit: 20,
    windowSeconds: 15 * 60,
  });

  const state = randomToken(32);
  const stateHash = await sha256Hex(state);
  const verifier = randomToken(64);
  const challenge = await sha256Base64Url(verifier);
  const returnTo = safeReturnTo(returnToValue);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1_000).toISOString();
  const verifierCiphertext = await encryptOAuthVerifier(
    verifier,
    `${provider}:${stateHash}`,
  );
  const db = getDb();

  await db
    .delete(oauthFlows)
    .where(lte(oauthFlows.expiresAt, now.toISOString()));
  await db.insert(oauthFlows).values({
    stateHash,
    provider,
    verifierCiphertext,
    returnTo,
    createdAt: now.toISOString(),
    expiresAt,
  });

  if (provider === "github") {
    const authorizationUrl = new URL("https://github.com/login/oauth/authorize");
    authorizationUrl.search = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      scope: "read:user user:email",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      allow_signup: "true",
    }).toString();
    return { authorizationUrl: authorizationUrl.toString(), state };
  }

  const authorizationUrl = new URL(
    "https://accounts.google.com/o/oauth2/v2/auth",
  );
  authorizationUrl.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return { authorizationUrl: authorizationUrl.toString(), state };
}

export function setOAuthStateCookie(
  response: Response,
  request: Request,
  provider: OAuthProvider,
  state: string,
): Response {
  response.headers.append(
    "set-cookie",
    serializeOAuthStateCookie(request, provider, state, 10 * 60),
  );
  return response;
}

export function clearOAuthStateCookie(
  response: Response,
  request: Request,
  provider: OAuthProvider,
): Response {
  response.headers.append(
    "set-cookie",
    serializeOAuthStateCookie(request, provider, "", 0),
  );
  return response;
}

export function requireOAuthStateCookie(
  request: Request,
  provider: OAuthProvider,
  state: string,
): void {
  const expectedName = oauthStateCookieName(provider);
  const cookieHeader = request.headers.get("cookie") ?? "";
  let cookieState: string | null = null;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== expectedName) {
      continue;
    }
    const value = part.slice(separator + 1).trim();
    cookieState = /^[A-Za-z0-9_-]{43}$/u.test(value) ? value : null;
    break;
  }
  if (
    !/^[A-Za-z0-9_-]{43}$/u.test(state) ||
    !cookieState ||
    !timingSafeTextEqual(cookieState, state)
  ) {
    throw new ApiError(
      400,
      "OAUTH_FLOW_INVALID",
      "The OAuth authorization flow is not bound to this browser.",
    );
  }
}

export async function completeOAuthFlow(
  request: Request,
  provider: OAuthProvider,
  state: string,
  code: string,
  requestId: string,
): Promise<{ viewer: User; returnTo: string }> {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(state) || code.length < 1 || code.length > 2048) {
    throw new ApiError(
      400,
      "OAUTH_CALLBACK_INVALID",
      "The OAuth callback parameters are invalid.",
    );
  }
  const config = getOAuthConfig(provider, request);
  if (getObservedRequestOrigin(request) !== getPublicOrigin(request)) {
    throw new ApiError(
      400,
      "OAUTH_CALLBACK_ORIGIN_MISMATCH",
      "The OAuth callback did not arrive on the configured application origin.",
    );
  }
  await consumeAuthRateLimit(request, {
    action: `oauth-callback-${provider}`,
    limit: 30,
    windowSeconds: 15 * 60,
  });

  const stateHash = await sha256Hex(state);
  const now = new Date().toISOString();
  const [flow] = await getDb()
    .select()
    .from(oauthFlows)
    .where(
      and(
        eq(oauthFlows.stateHash, stateHash),
        eq(oauthFlows.provider, provider),
      ),
    )
    .limit(1);
  if (
    !flow ||
    flow.usedAt ||
    Date.parse(flow.expiresAt) <= Date.now()
  ) {
    throw new ApiError(
      400,
      "OAUTH_FLOW_EXPIRED",
      "The OAuth authorization flow has expired. Start again.",
    );
  }

  const consumeResult = await getD1Binding()
    .prepare(
      `UPDATE oauth_flows
       SET used_at = ?
       WHERE state_hash = ? AND provider = ? AND used_at IS NULL AND expires_at > ?`,
    )
    .bind(now, stateHash, provider, now)
    .run();
  if ((consumeResult.meta.changes ?? 0) !== 1) {
    throw new ApiError(
      400,
      "OAUTH_FLOW_REPLAYED",
      "This OAuth authorization response has already been used.",
    );
  }

  const verifier = await decryptOAuthVerifier(
    flow.verifierCiphertext,
    `${provider}:${stateHash}`,
  );
  const identity =
    provider === "github"
      ? await exchangeGitHub(config, code, verifier)
      : await exchangeGoogle(config, code, verifier);
  const viewer = await upsertOAuthIdentity(
    provider,
    identity,
    requestId,
  );
  return { viewer, returnTo: safeReturnTo(flow.returnTo) };
}

export function getPublicOrigin(request: Request): string {
  const configured = process.env.DCHAT_PUBLIC_ORIGIN?.trim();
  if (!configured && process.env.NODE_ENV === "production") {
    throw new ApiError(
      503,
      "AUTH_ORIGIN_NOT_CONFIGURED",
      "OAuth requires an explicit DCHAT_PUBLIC_ORIGIN in production.",
    );
  }
  try {
    return getCanonicalPublicOrigin(request);
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.code === "PUBLIC_ORIGIN_INVALID"
    ) {
      throw new ApiError(
        503,
        "AUTH_ORIGIN_NOT_CONFIGURED",
        error.message,
      );
    }
    throw error;
  }
}

export function safeReturnTo(value: string | null): string {
  if (!value || value.length > 500 || !value.startsWith("/") || value.startsWith("//")) {
    return "/";
  }
  try {
    const parsed = new URL(value, "https://dchat.invalid");
    if (parsed.origin !== "https://dchat.invalid") return "/";
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

function getOAuthConfig(
  provider: OAuthProvider,
  request: Request,
): OAuthConfig {
  const clientId =
    (provider === "github"
      ? process.env.DCHAT_GITHUB_CLIENT_ID
      : process.env.DCHAT_GOOGLE_CLIENT_ID
    )?.trim() ?? "";
  const clientSecret =
    (provider === "github"
      ? process.env.DCHAT_GITHUB_CLIENT_SECRET
      : process.env.DCHAT_GOOGLE_CLIENT_SECRET
    )?.trim() ?? "";
  if (!clientId || !clientSecret) {
    throw new ApiError(
      503,
      "OAUTH_PROVIDER_NOT_CONFIGURED",
      `${provider === "github" ? "GitHub" : "Google"} sign-in is not configured for this deployment.`,
    );
  }
  const publicOrigin = getPublicOrigin(request);
  return {
    clientId,
    clientSecret,
    redirectUri: `${publicOrigin}/api/auth/oauth/${provider}/callback`,
  };
}

function serializeOAuthStateCookie(
  request: Request,
  provider: OAuthProvider,
  value: string,
  maxAge: number,
): string {
  const secure = shouldUseSecureCookies(request) ? "; Secure" : "";
  return `${oauthStateCookieName(provider)}=${value}; Path=/api/auth/oauth/${provider}/callback; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function oauthStateCookieName(provider: OAuthProvider): string {
  return `dchat_oauth_${provider}`;
}

function timingSafeTextEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function exchangeGitHub(
  config: OAuthConfig,
  code: string,
  verifier: string,
): Promise<ExternalIdentity> {
  const tokenResponse = await fetchJson(
    "https://github.com/login/oauth/access_token",
    {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: config.redirectUri,
        code_verifier: verifier,
      }),
    },
  );
  const accessToken = readAccessToken(tokenResponse);
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${accessToken}`,
    "x-github-api-version": "2022-11-28",
    "user-agent": "D-Chat",
  };
  const [profile, emailRows] = await Promise.all([
    fetchJson("https://api.github.com/user", { headers }),
    fetchJson("https://api.github.com/user/emails", { headers }),
  ]);
  if (!Array.isArray(emailRows)) {
    throw providerProfileError();
  }
  if (!isRecord(profile)) {
    throw providerProfileError();
  }
  const verifiedEmails = emailRows.filter(
    (
      row,
    ): row is { email: string; verified: true; primary?: boolean } =>
      isRecord(row) && row.verified === true && typeof row.email === "string",
  );
  const selectedEmail =
    verifiedEmails.find((row) => row.primary === true)?.email ??
    verifiedEmails[0]?.email;
  const email = normalizeIdentityEmail(selectedEmail);
  const subject =
    typeof profile.id === "number" || typeof profile.id === "string"
      ? String(profile.id)
      : "";
  if (!email || !subject || subject.length > 255) {
    throw providerProfileError();
  }
  return {
    subject,
    email,
    displayName: sanitizeDisplayName(
      typeof profile.name === "string"
        ? profile.name
        : typeof profile.login === "string"
          ? profile.login
          : email.split("@")[0]!,
    ),
    avatarUrl: sanitizeAvatarUrl(profile.avatar_url),
  };
}

async function exchangeGoogle(
  config: OAuthConfig,
  code: string,
  verifier: string,
): Promise<ExternalIdentity> {
  const tokenResponse = await fetchJson("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: config.redirectUri,
    }),
  });
  const accessToken = readAccessToken(tokenResponse);
  const profile = await fetchJson(
    "https://openidconnect.googleapis.com/v1/userinfo",
    {
      headers: { authorization: `Bearer ${accessToken}` },
    },
  );
  if (!isRecord(profile)) {
    throw providerProfileError();
  }
  const email = normalizeIdentityEmail(
    typeof profile.email === "string" ? profile.email : null,
  );
  const subject = typeof profile.sub === "string" ? profile.sub : "";
  if (
    !email ||
    profile.email_verified !== true ||
    !subject ||
    subject.length > 255
  ) {
    throw providerProfileError();
  }
  return {
    subject,
    email,
    displayName: sanitizeDisplayName(
      typeof profile.name === "string"
        ? profile.name
        : email.split("@")[0]!,
    ),
    avatarUrl: sanitizeAvatarUrl(profile.picture),
  };
}

async function upsertOAuthIdentity(
  provider: OAuthProvider,
  identity: ExternalIdentity,
  requestId: string,
): Promise<User> {
  const db = getDb();
  const now = new Date().toISOString();
  const [existingAccount] = await db
    .select({
      accountId: authAccounts.id,
      viewer: users,
      tenantStatus: tenants.status,
    })
    .from(authAccounts)
    .innerJoin(users, eq(users.id, authAccounts.userId))
    .innerJoin(tenants, eq(tenants.id, users.tenantId))
    .where(
      and(
        eq(authAccounts.provider, provider),
        eq(authAccounts.providerSubject, identity.subject),
      ),
    )
    .limit(1);
  if (existingAccount) {
    assertTenantActive(existingAccount.tenantStatus);
    const existingViewer = await activateInvitedOAuthViewer(
      existingAccount.viewer,
      requestId,
      provider,
    );
    assertAccountActive(existingViewer, existingAccount.tenantStatus);
    await db.batch([
      db
        .update(authAccounts)
        .set({ lastLoginAt: now, updatedAt: now })
        .where(eq(authAccounts.id, existingAccount.accountId)),
      db
        .update(users)
        .set({
          lastSeenAt: now,
          updatedAt: now,
        })
        .where(eq(users.id, existingViewer.id)),
      db.insert(auditLog).values({
        id: `audit_${crypto.randomUUID()}`,
        tenantId: existingViewer.tenantId,
        actorId: existingViewer.id,
        action: `auth.oauth.${provider}.login`,
        entityType: "user",
        entityId: existingViewer.id,
        metadataJson: JSON.stringify({ requestId, provider }),
        occurredAt: now,
      }),
    ]);
    return {
      ...existingViewer,
      lastSeenAt: now,
      updatedAt: now,
    };
  }

  const [existingUser] = await db
    .select({
      viewer: users,
      tenantStatus: tenants.status,
    })
    .from(users)
    .innerJoin(tenants, eq(tenants.id, users.tenantId))
    .where(eq(users.email, identity.email))
    .limit(1);
  if (existingUser) {
    assertTenantActive(existingUser.tenantStatus);
    if (existingUser.viewer.status === "disabled") {
      throw new ApiError(
        403,
        "ACCOUNT_DISABLED",
        "This DChat account is not active.",
      );
    }
    const isPending = existingUser.viewer.status === "invited";
    const activateImmediately =
      isPending && !isRegistrationApprovalRequired();
    const [unverifiedLocalAccount] = isPending
      ? await db
          .select({ id: authAccounts.id })
          .from(authAccounts)
          .where(
            and(
              eq(authAccounts.userId, existingUser.viewer.id),
              eq(authAccounts.provider, "local"),
            ),
          )
          .limit(1)
      : [];
    const retireUnverifiedLocalCredential = Boolean(unverifiedLocalAccount);
    const linkedViewer: User = activateImmediately
      ? {
          ...existingUser.viewer,
          status: "active",
          lastSeenAt: now,
          updatedAt: now,
        }
      : existingUser.viewer;
    try {
      await db.batch([
        db.insert(authAccounts).values({
          id: `auth_${crypto.randomUUID()}`,
          userId: linkedViewer.id,
          provider,
          providerSubject: identity.subject,
          passwordHash: null,
          createdAt: now,
          updatedAt: now,
          lastLoginAt: linkedViewer.status === "active" ? now : null,
        }),
        ...(retireUnverifiedLocalCredential
          ? [
              db
                .delete(authAccounts)
                .where(eq(authAccounts.id, unverifiedLocalAccount!.id)),
            ]
          : []),
        db
          .update(users)
          .set({
            status: linkedViewer.status,
            lastSeenAt:
              linkedViewer.status === "active" ? now : linkedViewer.lastSeenAt,
            updatedAt: now,
          })
          .where(eq(users.id, linkedViewer.id)),
        ...(activateImmediately
          ? [
              db.insert(auditLog).values({
                id: `audit_${crypto.randomUUID()}`,
                tenantId: linkedViewer.tenantId,
                actorId: linkedViewer.id,
                action: `auth.oauth.${provider}.access_activated`,
                entityType: "user",
                entityId: linkedViewer.id,
                metadataJson: JSON.stringify({
                  requestId,
                  provider,
                  policy: "automatic",
                  retiredUnverifiedLocalCredential:
                    retireUnverifiedLocalCredential,
                }),
                occurredAt: now,
              }),
            ]
          : []),
        db.insert(auditLog).values({
          id: `audit_${crypto.randomUUID()}`,
          tenantId: linkedViewer.tenantId,
          actorId: linkedViewer.id,
          action:
            linkedViewer.status === "active"
              ? `auth.oauth.${provider}.link`
              : `auth.oauth.${provider}.access_requested`,
          entityType: "user",
          entityId: linkedViewer.id,
          metadataJson: JSON.stringify({
            requestId,
            provider,
            retiredUnverifiedLocalCredential:
              retireUnverifiedLocalCredential,
          }),
          occurredAt: now,
        }),
      ]);
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      throw new ApiError(
        409,
        "OAUTH_ACCOUNT_CONFLICT",
        "This provider identity is already linked to another account.",
      );
    }
    return {
      ...linkedViewer,
      lastSeenAt:
        linkedViewer.status === "active" ? now : linkedViewer.lastSeenAt,
      updatedAt: now,
    };
  }

  const registrationTenant = await resolveRegistrationTenant();
  const tenantId = registrationTenant.id;
  const approvalRequired = isRegistrationApprovalRequired();
  const userId = `user_${crypto.randomUUID()}`;
  const viewer = {
    id: userId,
    tenantId,
    email: identity.email,
    displayName: identity.displayName,
    avatarUrl: identity.avatarUrl,
    role: "member" as const,
    accountType: "internal" as const,
    status: approvalRequired ? ("invited" as const) : ("active" as const),
    lastSeenAt: approvalRequired ? null : now,
    createdAt: now,
    updatedAt: now,
  } satisfies typeof users.$inferInsert;
  try {
    await db.batch([
      db.insert(users).values(viewer),
      db.insert(authAccounts).values({
        id: `auth_${crypto.randomUUID()}`,
        userId,
        provider,
        providerSubject: identity.subject,
        passwordHash: null,
        createdAt: now,
        updatedAt: now,
        lastLoginAt: approvalRequired ? null : now,
      }),
      db.insert(auditLog).values({
        id: `audit_${crypto.randomUUID()}`,
        tenantId,
        actorId: userId,
        action: approvalRequired
          ? `auth.oauth.${provider}.access_requested`
          : `auth.oauth.${provider}.registered`,
        entityType: "user",
        entityId: userId,
        metadataJson: JSON.stringify({
          requestId,
          provider,
          approvalRequired,
        }),
        occurredAt: now,
      }),
    ]);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ApiError(
        409,
        "OAUTH_ACCOUNT_CONFLICT",
        "This provider identity or email is already registered.",
      );
    }
    throw error;
  }
  return viewer as User;
}

async function activateInvitedOAuthViewer(
  viewer: User,
  requestId: string,
  provider: OAuthProvider,
): Promise<User> {
  if (viewer.status !== "invited" || isRegistrationApprovalRequired()) {
    return viewer;
  }
  const now = new Date().toISOString();
  await getDb().batch([
    getDb()
      .delete(authAccounts)
      .where(
        and(
          eq(authAccounts.userId, viewer.id),
          eq(authAccounts.provider, "local"),
        ),
      ),
    getDb()
      .update(users)
      .set({ status: "active", lastSeenAt: now, updatedAt: now })
      .where(eq(users.id, viewer.id)),
    getDb().insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: `auth.oauth.${provider}.access_activated`,
      entityType: "user",
      entityId: viewer.id,
      metadataJson: JSON.stringify({
        requestId,
        provider,
        policy: "automatic",
      }),
      occurredAt: now,
    }),
  ]);
  return {
    ...viewer,
    status: "active",
    lastSeenAt: now,
    updatedAt: now,
  };
}

async function fetchJson(
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown> | unknown[]> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new ApiError(
      502,
      "OAUTH_PROVIDER_UNAVAILABLE",
      "The identity provider could not be reached.",
    );
  }
  if (!response.ok) {
    throw new ApiError(
      502,
      "OAUTH_PROVIDER_REJECTED",
      "The identity provider rejected the authorization response.",
    );
  }
  try {
    const value: unknown = await response.json();
    if (!isRecord(value) && !Array.isArray(value)) throw new Error("shape");
    return value;
  } catch {
    throw new ApiError(
      502,
      "OAUTH_PROVIDER_INVALID_RESPONSE",
      "The identity provider returned an invalid response.",
    );
  }
}

function readAccessToken(value: Record<string, unknown> | unknown[]): string {
  if (
    !Array.isArray(value) &&
    typeof value.access_token === "string" &&
    value.access_token.length >= 16 &&
    value.access_token.length <= 4096
  ) {
    return value.access_token;
  }
  throw new ApiError(
    502,
    "OAUTH_TOKEN_EXCHANGE_FAILED",
    "The identity provider did not issue an access token.",
  );
}

function sanitizeDisplayName(value: string): string {
  const normalized = value.trim().replace(/[\u0000-\u001f\u007f]/gu, "");
  return normalized.slice(0, 80) || "D_Chat user";
}

function sanitizeAvatarUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function providerProfileError(): ApiError {
  return new ApiError(
    403,
    "OAUTH_VERIFIED_EMAIL_REQUIRED",
    "The identity provider must supply a verified email address.",
  );
}

function assertAccountActive(
  viewer: User,
  tenantStatus: "active" | "suspended",
): void {
  assertTenantActive(tenantStatus);
  if (viewer.status === "invited") {
    throw new ApiError(
      403,
      "ACCOUNT_PENDING_APPROVAL",
      "An administrator must approve this DChat account before sign-in.",
    );
  }
  if (viewer.status !== "active") {
    throw new ApiError(
      403,
      "ACCOUNT_DISABLED",
      "This DChat account is not active.",
    );
  }
}

function assertTenantActive(
  tenantStatus: "active" | "suspended",
): void {
  if (tenantStatus !== "active") {
    throw new ApiError(
      403,
      "TENANT_SUSPENDED",
      "This DChat workspace is not active.",
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
