import { Global, Module } from "@nestjs/common";

import { TenantLimitsController } from "./tenant-limits.controller";
import { TenantLimitsService } from "./tenant-limits.service";

@Global()
@Module({
  controllers: [TenantLimitsController],
  providers: [TenantLimitsService],
  exports: [TenantLimitsService],
})
export class TenantLimitsModule {}
