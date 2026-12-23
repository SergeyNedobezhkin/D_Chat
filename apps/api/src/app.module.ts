import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";

import { AdminChatsController } from "./admin-chats.controller";
import { AdminOverviewController } from "./admin-overview.controller";
import { AuditInterceptor } from "./audit/audit.interceptor";
import { AuditModule } from "./audit/audit.module";
import { AuthModule } from "./auth/auth.module";
import { AccessTokenGuard } from "./common/guards/access-token.guard";
import { RbacGuard } from "./common/guards/rbac.guard";
import { validateEnvironment } from "./config/environment";
import { DatabaseModule } from "./database/database.module";
import { FeatureFlagsController } from "./feature-flags/controller";
import { HealthModule } from "./health/health.module";
import { ChatModule } from "./modules/chat/chat.module";
import { ContactsModule } from "./modules/contacts/contacts.module";
import { NotificationsModule } from "./modules/notifications/notifications.module";
import { OutboxModule } from "./outbox/outbox.module";
import { RealtimeModule } from "./realtime/realtime.module";
import { RedisModule } from "./redis/redis.module";
import { TenantLimitsModule } from "./tenant-limits/tenant-limits.module";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
    }),
    EventEmitterModule.forRoot({
      wildcard: false,
      delimiter: ".",
      global: true,
    }),
    AuditModule,
    DatabaseModule,
    RedisModule,
    TenantLimitsModule,
    OutboxModule,
    AuthModule,
    ChatModule,
    ContactsModule,
    NotificationsModule,
    RealtimeModule,
    HealthModule,
  ],
  controllers: [FeatureFlagsController, AdminOverviewController, AdminChatsController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: AccessTokenGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RbacGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditInterceptor,
    },
  ],
})
export class AppModule {}
