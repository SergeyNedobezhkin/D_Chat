import { Global, Module } from "@nestjs/common";

import { AdminAuditController } from "./admin-audit.controller";
import { AuditInterceptor } from "./audit.interceptor";
import { AuditService } from "./audit.service";

@Global()
@Module({
  controllers: [AdminAuditController],
  providers: [AuditService, AuditInterceptor],
  exports: [AuditService, AuditInterceptor],
})
export class AuditModule {}
