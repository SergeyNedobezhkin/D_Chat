import { and, eq, lt } from "drizzle-orm";
import { getDb } from "@/db";
import {
  auditLog,
  authAccounts,
  authRequests,
  tenants,
  users,
  type User,
} from "@/db/schema";
import {
  hashPassword,
  keyedFingerprint,
  timingSafeTextEqual,
  verifyPassword,
} from "./auth-crypto";
import { normalizeIdentityEmail } from "./auth";
import { consumeAuthRateLimit } from "./auth-rate-limit";
import { ApiError, requiredString } from "./http";
import { isUniqueConstraintError } from "./idempotency";
import { resolveOwnerBootstrap, resolveRegistrationTenant } from "./registration";
import { requireVerificationMail } from "./verification-mail";

const AUTH_REQUEST_RETENTION_MS = 24 * 60 * 60 * 1_000;
const DUMMY_PASSWORD_HASH =
  "pbkdf2-sha256$600000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export type PublicAuthViewer = {
  id: string;
  tenantId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  role: User["role"];
  accountType: User["accountType"];
  status: User["status"];
};

export async function registerLocalAccount(
  request: Request,
  input: Record<string, unknown>,
  requestId: string,
): Promise<{ viewer: User; deduplicated: boolean }> {
  const email = parseEmail(input.email);
  const displayName = parseDisplayName(input.displayName);
  const password = parsePassword(input.password);
  const clientNonce = parseClientNonce(input.clientNonce);
  await enforceRegistrationLimits(request, email);

  const [nonceHash, requestHash] = await Promise.all([
    keyedFingerprint(`auth-register-nonce:${clientNonce}`),
    keyedFingerprint(
      JSON.stringify(["auth-register-v1", email, displayName, password]),
    ),
  ]);
  const db = getDb();
  const now = new Date().toISOString();

  await db
    .delete(authRequests)
    .where(lt(authRequests.expiresAt, now));
  const [existingRequest] = await db
    .select()
    .from(authRequests)
    .where(
      and(
        eq(authRequests.scope, "local.register"),
        eq(authRequests.nonceHash, nonceHash),
      ),
    )
    .limit(1);
  if (existingRequest) {
    if (existingRequest.requestHash !== requestHash) {
      throw new ApiError(
        409,
        "IDEMPOTENCY_KEY_REUSED",
        "clientNonce was already used with a different registration request.",
      );
    }
    if (!existingRequest.resultUserId) {
      throw new ApiError(
        409,
        "REGISTRATION_IN_PROGRESS",
        "This registration request has not completed.",
      );
    }
    const viewer = await verifyExistingRegistration(
      existingRequest.resultUserId,
      email,
      password,
    );
    return { viewer, deduplicated: true };
  }

  const [existingUser] = await db
    .select({ id: users.id, status: users.status })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (existingUser) {
    if (existingUser.status === "invited") {
      const viewer = await verifyExistingRegistration(existingUser.id, email, password);
      return { viewer, deduplicated: true };
    }
    throw new ApiError(
      409,
      "ACCOUNT_EXISTS",
      "An account with this email already exists.",
    );
  }

  const passwordHash = await hashPassword(password);
  const ownerBootstrap = await resolveOwnerBootstrap(email, password);
  if (!ownerBootstrap) requireVerificationMail();
  const registrationTenant =
    ownerBootstrap ?? (await resolveRegistrationTenant());
  const tenantId = registrationTenant.id;
  // Ordinary users stay invited until the email challenge succeeds. No admin approval.
  const emailVerificationRequired = !ownerBootstrap;
  const activateImmediately = Boolean(ownerBootstrap);
  const userId = `user_${crypto.randomUUID()}`;
  const accountId = `auth_${crypto.randomUUID()}`;
  const viewer = {
    id: userId,
    tenantId,
    email,
    displayName,
    avatarUrl: null,
    role: ownerBootstrap ? ("owner" as const) : ("member" as const),
    accountType: "internal" as const,
    status: activateImmediately ? ("active" as const) : ("invited" as const),
    lastSeenAt: activateImmediately ? now : null,
    createdAt: now,
    updatedAt: now,
  } satisfies typeof users.$inferInsert;

  const userWrite = db.insert(users).values(viewer);
  const accountWrite = db.insert(authAccounts).values({
    id: accountId,
    userId,
    provider: "local",
    providerSubject: email,
    passwordHash,
    createdAt: now,
    updatedAt: now,
    lastLoginAt: activateImmediately ? now : null,
  });
  const requestWrite = db.insert(authRequests).values({
    scope: "local.register",
    nonceHash,
    requestHash,
    resultUserId: userId,
    createdAt: now,
    expiresAt: new Date(
      Date.parse(now) + AUTH_REQUEST_RETENTION_MS,
    ).toISOString(),
  });
  const auditWrite = db.insert(auditLog).values({
    id: `audit_${crypto.randomUUID()}`,
    tenantId,
    actorId: userId,
    action: ownerBootstrap
      ? "auth.local.owner_bootstrap"
      : "auth.local.verification_requested",
    entityType: "user",
    entityId: userId,
    metadataJson: JSON.stringify({
      requestId,
      method: "local",
      emailVerificationRequired,
      ownerBootstrap: Boolean(ownerBootstrap),
    }),
    occurredAt: now,
  });

  try {
    if (ownerBootstrap) {
      await db.batch([
        db.insert(tenants).values({
          id: tenantId,
          slug: tenantId.toLowerCase(),
          name: ownerBootstrap.name,
          status: "active",
          createdAt: now,
          updatedAt: now,
        }),
        userWrite,
        accountWrite,
        requestWrite,
        auditWrite,
      ]);
    } else {
      await db.batch([userWrite, accountWrite, requestWrite, auditWrite]);
    }
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ApiError(
        409,
        "ACCOUNT_EXISTS",
        "An account with this email already exists.",
      );
    }
    throw error;
  }

  return { viewer: viewer as User, deduplicated: false };
}

export async function authenticateLocalAccount(
  request: Request,
  input: Record<string, unknown>,
  requestId: string,
): Promise<User> {
  const email = parseEmail(input.email);
  const password = parsePassword(input.password);
  await enforceLoginLimits(request, email);

  const [account] = await getDb()
    .select({
      account: authAccounts,
      viewer: users,
      tenantStatus: tenants.status,
    })
    .from(authAccounts)
    .innerJoin(users, eq(users.id, authAccounts.userId))
    .innerJoin(tenants, eq(tenants.id, users.tenantId))
    .where(
      and(
        eq(authAccounts.provider, "local"),
        eq(authAccounts.providerSubject, email),
      ),
    )
    .limit(1);

  let passwordMatches = await verifyPassword(
    password,
    account?.account.passwordHash ?? DUMMY_PASSWORD_HASH,
  );
  if (!passwordMatches) {
    passwordMatches = await recoverConfiguredOwnerPassword(
      account,
      email,
      password,
      requestId,
    );
  }
  if (!account || !passwordMatches) {
    throw new ApiError(
      401,
      "INVALID_CREDENTIALS",
      "Email or password is incorrect.",
    );
  }
  if (account.tenantStatus !== "active") {
    throw new ApiError(
      403,
      "TENANT_SUSPENDED",
      "This D_Chat workspace is not active.",
    );
  }
  const viewer = account.viewer;
  if (viewer.status === "invited") {
    return viewer; // Login route must return a challenge, never a session.
  }
  if (viewer.status !== "active") {
    throw new ApiError(
      403,
      "ACCOUNT_DISABLED",
      "This DChat account is not active.",
    );
  }

  const now = new Date().toISOString();
  await getDb().batch([
    getDb()
      .update(authAccounts)
      .set({ lastLoginAt: now, updatedAt: now })
      .where(eq(authAccounts.id, account.account.id)),
    getDb()
      .update(users)
      .set({ lastSeenAt: now, updatedAt: now })
      .where(eq(users.id, viewer.id)),
    getDb().insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "auth.local.login",
      entityType: "user",
      entityId: viewer.id,
      metadataJson: JSON.stringify({ requestId, method: "local" }),
      occurredAt: now,
    }),
  ]);

  return { ...viewer, lastSeenAt: now, updatedAt: now };
}

async function recoverConfiguredOwnerPassword(
  account:
    | {
        account: typeof authAccounts.$inferSelect;
        viewer: User;
        tenantStatus: string;
      }
    | undefined,
  email: string,
  password: string,
  requestId: string,
): Promise<boolean> {
  if (
    !account ||
    process.env.DCHAT_BOOTSTRAP_OWNER_RECOVERY !== "enabled"
  ) {
    return false;
  }

  const configuredEmail =
    process.env.DCHAT_BOOTSTRAP_OWNER_EMAIL?.trim().toLowerCase() ?? "";
  const configuredPassword = process.env.DCHAT_BOOTSTRAP_OWNER_PASSWORD ?? "";
  const configuredTenantId =
    process.env.DCHAT_REGISTRATION_TENANT_ID?.trim() ?? "";
  const [emailMatches, passwordMatches] = await Promise.all([
    timingSafeTextEqual(configuredEmail, email),
    timingSafeTextEqual(configuredPassword, password),
  ]);

  if (
    !configuredEmail ||
    !configuredPassword ||
    !emailMatches ||
    !passwordMatches ||
    account.tenantStatus !== "active" ||
    account.viewer.role !== "owner" ||
    account.viewer.status !== "active" ||
    account.viewer.accountType !== "internal" ||
    account.account.provider !== "local" ||
    account.account.providerSubject !== email ||
    (configuredTenantId && account.viewer.tenantId !== configuredTenantId)
  ) {
    return false;
  }

  const now = new Date().toISOString();
  await getDb().batch([
    getDb()
      .update(authAccounts)
      .set({
        passwordHash: await hashPassword(password),
        updatedAt: now,
      })
      .where(eq(authAccounts.id, account.account.id)),
    getDb().insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: account.viewer.tenantId,
      actorId: account.viewer.id,
      action: "auth.local.owner_recovery",
      entityType: "user",
      entityId: account.viewer.id,
      metadataJson: JSON.stringify({ requestId, method: "bootstrap-secret" }),
      occurredAt: now,
    }),
  ]);
  return true;
}

export function toPublicAuthViewer(viewer: User): PublicAuthViewer {
  return {
    id: viewer.id,
    tenantId: viewer.tenantId,
    email: viewer.email,
    displayName: viewer.displayName,
    avatarUrl: viewer.avatarUrl,
    role: viewer.role,
    accountType: viewer.accountType,
    status: viewer.status,
  };
}

async function verifyExistingRegistration(
  userId: string,
  email: string,
  password: string,
): Promise<User> {
  const [account] = await getDb()
    .select({ viewer: users, account: authAccounts })
    .from(authAccounts)
    .innerJoin(users, eq(users.id, authAccounts.userId))
    .where(
      and(
        eq(authAccounts.userId, userId),
        eq(authAccounts.provider, "local"),
        eq(authAccounts.providerSubject, email),
      ),
    )
    .limit(1);
  if (
    !account ||
    !account.account.passwordHash ||
    !(await verifyPassword(password, account.account.passwordHash))
  ) {
    throw new ApiError(
      409,
      "IDEMPOTENCY_RESULT_UNAVAILABLE",
      "The completed registration cannot be replayed.",
    );
  }
  return account.viewer;
}

async function enforceRegistrationLimits(
  request: Request,
  email: string,
): Promise<void> {
  await Promise.all([
    consumeAuthRateLimit(request, {
      action: "register-ip",
      limit: 8,
      windowSeconds: 15 * 60,
    }),
    consumeAuthRateLimit(request, {
      action: "register-account",
      discriminator: email,
      scopeByAddress: false,
      limit: 4,
      windowSeconds: 60 * 60,
    }),
  ]);
}

async function enforceLoginLimits(
  request: Request,
  email: string,
): Promise<void> {
  await Promise.all([
    consumeAuthRateLimit(request, {
      action: "login-ip",
      limit: 30,
      windowSeconds: 15 * 60,
    }),
    consumeAuthRateLimit(request, {
      action: "login-account",
      discriminator: email,
      scopeByAddress: false,
      limit: 10,
      windowSeconds: 15 * 60,
    }),
  ]);
}

function parseEmail(value: unknown): string {
  if (typeof value !== "string") {
    throw new ApiError(400, "INVALID_FIELD", "email must be a string.");
  }
  const email = normalizeIdentityEmail(value);
  if (!email) {
    throw new ApiError(400, "INVALID_EMAIL", "Enter a valid email address.");
  }
  return email;
}

function parseDisplayName(value: unknown): string {
  const displayName = requiredString(value, "displayName", {
    min: 2,
    max: 80,
  });
  if (/[\u0000-\u001f\u007f]/u.test(displayName)) {
    throw new ApiError(
      400,
      "INVALID_DISPLAY_NAME",
      "displayName contains unsupported control characters.",
    );
  }
  return displayName;
}

function parsePassword(value: unknown): string {
  const password = requiredString(value, "password", {
    min: 12,
    max: 128,
    trim: false,
  });
  if (password.trim().length < 12) {
    throw new ApiError(
      400,
      "WEAK_PASSWORD",
      "Use at least 12 non-whitespace characters.",
    );
  }
  return password;
}

function parseClientNonce(value: unknown): string {
  const nonce = requiredString(value, "clientNonce", {
    min: 8,
    max: 100,
  });
  if (!/^[A-Za-z0-9._:-]+$/u.test(nonce)) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      "clientNonce has an invalid format.",
    );
  }
  return nonce;
}
