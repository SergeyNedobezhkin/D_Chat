import { PushWorker } from "./push-worker";
import { PushTransport } from "./push-transport";
import { SubscriptionsController } from "./subscriptions.controller";
import { Module } from "@nestjs/common";

import { NotificationPreferencesController } from "./notification-preferences.controller";
import { NotificationPreferencesService } from "./notification-preferences.service";

@Module({
  controllers: [SubscriptionsController, NotificationPreferencesController],
  providers: [PushWorker, PushTransport, NotificationPreferencesService],
})
export class NotificationsModule {}
