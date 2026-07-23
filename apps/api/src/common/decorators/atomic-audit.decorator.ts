import { SetMetadata } from "@nestjs/common";

export const ATOMIC_AUDIT_KEY = "dchat:atomic-audit";

/**
 * Marks a mutation whose domain service writes its audit record in the same
 * database transaction as the state change.
 */
export const AtomicAudit = () => SetMetadata(ATOMIC_AUDIT_KEY, true);
