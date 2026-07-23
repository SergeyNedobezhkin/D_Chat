import { createParamDecorator, type ExecutionContext } from "@nestjs/common";

import type { AuthPrincipal } from "../auth-principal";

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthPrincipal => {
    const request = context
      .switchToHttp()
      .getRequest<{ user: AuthPrincipal }>();
    return request.user;
  },
);
