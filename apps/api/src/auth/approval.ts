import type { AdminUserStatus, OAuthApproval, UpdateAdminUserRequest } from "@d-chat/contracts";
import type { Prisma } from "@prisma/client";

export function pendingOAuth(tenantId: string): Prisma.UserWhereInput {
  return {
    tenantId, tenant: { status: "ACTIVE" }, status: "INVITED",
    passwordHash: null, emailVerification: null,
    identities: { some: { tenantId, provider: { in: ["google", "github"] }, activatedAt: null } },
  };
}

export function approvalView(identities: { provider: string; activatedAt: Date | null }[]): OAuthApproval | undefined {
  const providers: OAuthApproval["providers"] = [];
  for (const { provider, activatedAt } of identities) {
    if (activatedAt === null && (provider === "google" || provider === "github")) providers.push(provider);
  }
  return providers.length ? { eligible: true, providers: providers.sort() } : undefined;
}

export function approvalDecision(status: AdminUserStatus, input: UpdateAdminUserRequest, pending?: OAuthApproval) {
  // A stale approval must never restore an account subsequently disabled by another admin.
  if (input.approve && (input.status !== undefined || status !== "INVITED")) return "deny";
  if (status !== "INVITED" || (!input.approve && !input.status)) return "ordinary";
  // Also close INVITED -> SUSPENDED/REVOKED -> ACTIVE for unverified local users.
  return pending && !input.roles && (input.approve || input.status === "ACTIVE") ? "approve" : "deny";
}
