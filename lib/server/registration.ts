import { getD1Binding } from "@/db";
import { timingSafeTextEqual } from "./auth-crypto";
import { ApiError } from "./http";

export type RegistrationTenant = {
  id: string;
  name: string;
};

export type OwnerBootstrap = {
  id: string;
  name: string;
};

/**
 * Verified OAuth identities may be admitted immediately in consumer-style
 * deployments. A closed corporate workspace can opt back into review. Local
 * password registration deliberately ignores this policy and remains pending
 * until email ownership can be verified or an administrator activates it.
 */
export function isRegistrationApprovalRequired(): boolean {
  const policy =
    process.env.DCHAT_REGISTRATION_APPROVAL?.trim().toLowerCase() ||
    "automatic";
  if (policy === "automatic") return false;
  if (policy === "required") return true;
  throw new ApiError(
    500,
    "REGISTRATION_POLICY_INVALID",
    "DCHAT_REGISTRATION_APPROVAL must be automatic or required.",
  );
}

/**
 * A fresh self-hosted installation has no administrator who can approve the
 * first account. Operators may claim exactly one initial owner by supplying
 * both bootstrap credentials through the server environment. The path closes
 * permanently as soon as any tenant exists.
 */
export async function resolveOwnerBootstrap(
  email: string,
  password: string,
): Promise<OwnerBootstrap | null> {
  const bootstrapEmail =
    process.env.DCHAT_BOOTSTRAP_OWNER_EMAIL?.trim().toLowerCase() ?? "";
  const bootstrapPassword = process.env.DCHAT_BOOTSTRAP_OWNER_PASSWORD ?? "";
  if (!bootstrapEmail || !bootstrapPassword) return null;
  if (
    bootstrapEmail !== email ||
    !(await timingSafeTextEqual(bootstrapPassword, password))
  ) {
    return null;
  }

  const tenantId =
    process.env.DCHAT_REGISTRATION_TENANT_ID?.trim() || "tenant-dchat-primary";
  if (!/^[A-Za-z0-9._:-]{3,100}$/u.test(tenantId)) {
    throw registrationUnavailable();
  }
  const tenantName =
    process.env.DCHAT_BOOTSTRAP_TENANT_NAME?.trim().slice(0, 120) || "DChat";
  const existing = await getD1Binding()
    .prepare("SELECT COUNT(*) AS value FROM tenants")
    .first<{ value: number }>();
  if (Number(existing?.value ?? 0) !== 0) return null;
  return { id: tenantId, name: tenantName };
}

/**
 * Self-registration is always routed into one administrator-owned workspace.
 * Admission policy is evaluated by the identity-specific registration path;
 * resolving a tenant alone never grants access.
 */
export async function resolveRegistrationTenant(): Promise<RegistrationTenant> {
  const configured = process.env.DCHAT_REGISTRATION_TENANT_ID?.trim() ?? "";
  if (configured && !/^[A-Za-z0-9._:-]{3,100}$/u.test(configured)) {
    throw registrationUnavailable();
  }

  const d1 = getD1Binding();
  if (configured) {
    const tenant = await d1
      .prepare(
        `SELECT t.id, t.name
         FROM tenants AS t
         WHERE t.id = ?
           AND t.status = 'active'
           AND EXISTS (
             SELECT 1
             FROM users AS owner
             WHERE owner.tenant_id = t.id
               AND owner.role IN ('owner','admin')
               AND owner.account_type = 'internal'
               AND owner.status = 'active'
           )
         LIMIT 1`,
      )
      .bind(configured)
      .first<RegistrationTenant>();
    if (!tenant) throw registrationUnavailable();
    return tenant;
  }

  const result = await d1
    .prepare(
      `SELECT t.id, t.name
       FROM tenants AS t
       WHERE t.status = 'active'
         AND EXISTS (
           SELECT 1
           FROM users AS owner
           WHERE owner.tenant_id = t.id
             AND owner.role IN ('owner','admin')
             AND owner.account_type = 'internal'
             AND owner.status = 'active'
         )
       ORDER BY t.created_at, t.id
       LIMIT 2`,
    )
    .all<RegistrationTenant>();
  if (result.results.length !== 1) throw registrationUnavailable();
  return result.results[0]!;
}

function registrationUnavailable(): ApiError {
  return new ApiError(
    503,
    "REGISTRATION_WORKSPACE_NOT_CONFIGURED",
    "Self-registration is not connected to an administrator-owned workspace.",
  );
}
