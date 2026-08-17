import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  auditLog,
  authAccounts,
  tenants,
  users,
  type User,
} from "@/db/schema";
import { ApiError } from "./http";
import { findAppSessionViewer } from "./session";

const USER_EMAIL_HEADER = "oai-authenticated-user-email";
const USER_FULL_NAME_HEADER = "oai-authenticated-user-full-name";
const USER_FULL_NAME_ENCODING_HEADER =
  "oai-authenticated-user-full-name-encoding";
const PERCENT_ENCODED_UTF8 = "percent-encoded-utf-8";

export type RequestIdentity = {
  email: string;
  displayName: string;
};

export type ResolvedViewer = {
  viewer: User;
  method: "sites" | "session" | "development-demo";
};

export function normalizeIdentityEmail(
  value: string | null | undefined,
): string | null {
  const email = value?.trim().toLocaleLowerCase("en-US");
  return email &&
    email.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? email
    : null;
}

export function getRequestIdentity(request: Request): RequestIdentity {
  const email = normalizeIdentityEmail(request.headers.get(USER_EMAIL_HEADER));

  if (!email) {
    throw new ApiError(
      401,
      "AUTH_REQUIRED",
      "An authenticated workspace identity is required.",
    );
  }

  let fullName: string | null = null;
  const encodedName = request.headers.get(USER_FULL_NAME_HEADER);
  if (
    encodedName &&
    request.headers.get(USER_FULL_NAME_ENCODING_HEADER) === PERCENT_ENCODED_UTF8
  ) {
    try {
      const decoded = decodeURIComponent(encodedName).trim();
      if (decoded && decoded.length <= 120 && !/[\u0000-\u001f\u007f]/.test(decoded)) {
        fullName = decoded;
      }
    } catch {
      // The optional display name is ignored when the forwarded value is invalid.
    }
  }

  return {
    email,
    displayName: fullName ?? email.split("@")[0] ?? email,
  };
}

export async function resolveRequestViewer(
  request: Request,
): Promise<ResolvedViewer> {
  const sitesIdentity = getTrustedSitesIdentity(request);
  if (sitesIdentity) {
    return {
      viewer: await loadActiveViewerByEmail(sitesIdentity.email, true),
      method: "sites",
    };
  }

  const sessionViewer = await findAppSessionViewer(request);
  if (sessionViewer) {
    return { viewer: sessionViewer, method: "session" };
  }

  const allowFixedDevelopmentIdentity =
    process.env.NODE_ENV === "development" &&
    process.env.DCHAT_DEMO_BOOTSTRAP === "enabled";
  if (allowFixedDevelopmentIdentity) {
    return {
      viewer: await loadActiveViewerByEmail("demo.owner@dchat.local"),
      method: "development-demo",
    };
  }

  throw new ApiError(
    401,
    "AUTH_REQUIRED",
    "Sign in to access this D_Chat workspace.",
  );
}

export async function requireViewer(request: Request): Promise<User> {
  return (await resolveRequestViewer(request)).viewer;
}

export function getTrustedSitesIdentity(
  request: Request,
): RequestIdentity | null {
  const emailHeader = request.headers.get(USER_EMAIL_HEADER);
  if (!emailHeader) return null;

  const configured = process.env.DCHAT_TRUST_SITES_IDENTITY;
  if (configured !== "enabled") return null;
  return getRequestIdentity(request);
}

async function loadActiveViewerByEmail(
  email: string,
  activateTrustedInvitation = false,
): Promise<User> {
  const [account] = await getDb()
    .select({
      viewer: users,
      tenantStatus: tenants.status,
    })
    .from(users)
    .innerJoin(tenants, eq(tenants.id, users.tenantId))
    .where(eq(users.email, email))
    .limit(1);

  if (!account) {
    throw new ApiError(
      403,
      "NOT_PROVISIONED",
      "This workspace user has not been provisioned in D_Chat.",
    );
  }
  const viewer = account.viewer;
  if (account.tenantStatus !== "active") {
    throw new ApiError(
      403,
      "TENANT_SUSPENDED",
      "This D_Chat workspace is not active.",
    );
  }
  if (viewer.status === "invited" && activateTrustedInvitation) {
    const now = new Date().toISOString();
    const db = getDb();
    await db.batch([
      db
        .delete(authAccounts)
        .where(
          and(
            eq(authAccounts.userId, viewer.id),
            eq(authAccounts.provider, "local"),
          ),
        ),
      db
        .update(users)
        .set({ status: "active", lastSeenAt: now, updatedAt: now })
        .where(and(eq(users.id, viewer.id), eq(users.status, "invited"))),
      db.insert(auditLog).values({
        id: `audit_${crypto.randomUUID()}`,
        tenantId: viewer.tenantId,
        actorId: viewer.id,
        action: "auth.sites.access_activated",
        entityType: "user",
        entityId: viewer.id,
        metadataJson: JSON.stringify({
          method: "sites",
          retiredUnverifiedLocalCredential: true,
        }),
        occurredAt: now,
      }),
    ]);
    // Re-read both account and tenant state so a concurrent disable/suspension
    // cannot be overwritten into an authenticated response.
    return loadActiveViewerByEmail(email);
  }
  if (viewer.status !== "active") {
    throw new ApiError(
      403,
      "ACCOUNT_DISABLED",
      "This D_Chat account is not active.",
    );
  }

  return viewer;
}

export function requireTenantRole(
  viewer: User,
  allowed: readonly User["role"][],
): void {
  if (!allowed.includes(viewer.role)) {
    throw new ApiError(
      403,
      "ROLE_FORBIDDEN",
      "Your D_Chat role does not allow this action.",
    );
  }
}
