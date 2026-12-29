import { TicketController, Tickets } from "./tickets";
import { Module } from "@nestjs/common";

import { AuthModule } from "../auth/auth.module";
import { ChatModule } from "../modules/chat/chat.module";
import { ChatGateway } from "./chat.gateway";

@Module({
  imports: [AuthModule, ChatModule],
  controllers: [TicketController],
  providers: [ChatGateway, Tickets],
})
export class RealtimeModule {}
