import type { UserRole } from "@d-chat/contracts";
import { SetMetadata } from "@nestjs/common";

export const ROLES_KEY = "dchat:roles";
export const Roles = (
  ...roles: UserRole[]
): MethodDecorator & ClassDecorator => SetMetadata(ROLES_KEY, roles);
