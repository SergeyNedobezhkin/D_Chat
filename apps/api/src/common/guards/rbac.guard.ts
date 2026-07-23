import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from "@nestjs/common";
import type { UserRole } from "@d-chat/contracts";
import { Reflector } from "@nestjs/core";

import type { AuthPrincipal } from "../auth-principal";
import { ROLES_KEY } from "../decorators/roles.decorator";

@Injectable()
export class RbacGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requiredRoles?.length) {
      return true;
    }

    const request = context
      .switchToHttp()
      .getRequest<{ user?: AuthPrincipal }>();
    return requiredRoles.some((role) => request.user?.roles.includes(role));
  }
}
