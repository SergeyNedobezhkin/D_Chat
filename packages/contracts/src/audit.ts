export interface AdminAuditEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  conversationId: string | null;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  occurredAt: string;
  metadata: Record<string, unknown>;
}

export interface ListAdminAuditQuery {
  action?: string;
  actorId?: string;
  cursor?: string;
  limit?: number;
}

export interface ListAdminAuditResponse {
  entries: AdminAuditEntry[];
  cursor: string | null;
}
