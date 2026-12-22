import type { AdminFeatureFlag } from "./feature-flags.js";
import type { AdminAuditEntry } from "./audit.js";

export interface AdminOverview {
  generatedAt: string;
  counts: {
    usersActive: number;
    usersInvited: number;
    usersSuspended: number;
    usersRevoked: number;
    chatsTotal: number;
    invitesPending: number;
    reportsOpen: number;
    messages24h: number;
  };
  featureFlags: AdminFeatureFlag[];
  recentAudit: Pick<AdminAuditEntry, "id" | "action" | "actorName" | "occurredAt">[];
}

export interface AdminOverviewResponse {
  overview: AdminOverview;
}
