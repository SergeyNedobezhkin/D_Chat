import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Observable } from "rxjs";
import { tap } from "rxjs/operators";

import type { AuthPrincipal } from "../common/auth-principal";
import { ATOMIC_AUDIT_KEY } from "../common/decorators/atomic-audit.decorator";
import { AuditService } from "./audit.service";

interface HttpRequestShape {
  id?: string;
  method: string;
  url: string;
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
  params?: Record<string, unknown>;
  user?: AuthPrincipal;
}

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly audit: AuditService,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") {
      return next.handle();
    }
    const request = context.switchToHttp().getRequest<HttpRequestShape>();
    const hasAtomicAudit = this.reflector.getAllAndOverride<boolean>(
      ATOMIC_AUDIT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (
      hasAtomicAudit ||
      !request.user ||
      !["POST", "PUT", "PATCH", "DELETE"].includes(request.method)
    ) {
      return next.handle();
    }

    return next.handle().pipe(
      tap(() => {
        const resourceId = this.firstStringValue(request.params);
        const userAgent = request.headers["user-agent"];
        void this.audit.record({
          principal: request.user as AuthPrincipal,
          action: `${request.method} ${request.url.split("?")[0]}`,
          resourceType: this.resourceType(request.url),
          ...(resourceId ? { resourceId } : {}),
          ...(request.ip ? { ipAddress: request.ip } : {}),
          ...(typeof userAgent === "string" ? { userAgent } : {}),
          metadata: request.id ? { requestId: request.id } : {},
        });
      }),
    );
  }

  private firstStringValue(
    params?: Record<string, unknown>,
  ): string | undefined {
    return Object.values(params ?? {}).find(
      (value): value is string => typeof value === "string",
    );
  }

  private resourceType(url: string): string {
    const segments = url.split("?")[0]?.split("/").filter(Boolean) ?? [];
    const apiIndex = segments.findIndex((segment) => segment === "v1");
    return segments[apiIndex + 1] ?? segments[0] ?? "unknown";
  }
}
