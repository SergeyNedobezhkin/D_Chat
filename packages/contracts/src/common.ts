export const USER_ROLES = [
  "OWNER",
  "ADMIN",
  "SECURITY_ADMIN",
  "EMPLOYEE",
  "SUPPORT",
  "CUSTOMER",
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export interface ApiError {
  code: string;
  message: string;
  requestId?: string;
  details?: Record<string, unknown>;
}

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface RequestContext {
  requestId: string;
  tenantId: string;
  actorId: string;
}
