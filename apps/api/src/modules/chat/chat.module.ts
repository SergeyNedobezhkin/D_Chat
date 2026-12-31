import { ScanService } from "../media/scan.service";
import { Module } from "@nestjs/common";

import { OutboxModule } from "../../outbox/outbox.module";
import { AvatarController } from "../media/avatar.controller";
import { AuthModule } from "../../auth/auth.module";
import { DownloadController } from "../media/download.controller";
import { MediaController } from "../media/media.controller";
import { MediaStorage } from "../media/storage";
import { ChatController } from "./chat.controller";
import { ChatService } from "./chat.service";
import { ConversationPinController } from "./conversation-pin.controller";
import { ConversationPinService } from "./conversation-pin.service";
import { MessageReactionController } from "./message-reaction.controller";
import { MessageReactionService } from "./message-reaction.service";
import {
  AdminMessageReportController,
  MessageReportController,
} from "./message-report.controller";
import { MessageReportService } from "./message-report.service";
import { NotificationPreferencesController } from "./notification-preferences.controller";
import { NotificationPreferencesService } from "./notification-preferences.service";
import { PinnedConversationsController } from "./pinned-conversations.controller";
import { PinnedConversationsService } from "./pinned-conversations.service";

@Module({
  imports: [OutboxModule, AuthModule],
  controllers: [
    ChatController,
    MediaController,
    DownloadController,
    AvatarController,
    PinnedConversationsController,
    NotificationPreferencesController,
    ConversationPinController,
    MessageReactionController,
    MessageReportController,
    AdminMessageReportController,
  ],
  providers: [
    ChatService,
    MediaStorage,
    ScanService,
    PinnedConversationsService,
    NotificationPreferencesService,
    ConversationPinService,
    MessageReactionService,
    MessageReportService,
  ],
  exports: [ChatService],
})
export class ChatModule {}
