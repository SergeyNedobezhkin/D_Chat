import type { UserRole } from "@d-chat/contracts";

export interface AuthPrincipal {
  userId: string;
  tenantId: string;
  sessionId: string;
  roles: UserRole[];
}
