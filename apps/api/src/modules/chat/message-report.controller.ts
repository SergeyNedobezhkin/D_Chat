import type { ReportMessageResponse } from "@d-chat/contracts";
import {
  Body,
  Controller,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from "@nestjs/common";
import type { FastifyReply } from "fastify";

import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ReportMessageDto } from "./dto/chat.dto";
import { MessageReportService } from "./message-report.service";

@Controller("messages")
export class MessageReportController {
  constructor(private readonly reports: MessageReportService) {}

  @Post(":messageId/report")
  @AtomicAudit()
  async report(
    @CurrentUser() user: AuthPrincipal,
    @Param("messageId", ParseUUIDPipe) messageId: string,
    @Body() body: ReportMessageDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ReportMessageResponse> {
    const result = await this.reports.report(user, messageId, body);
    reply.status(result.deduplicated ? HttpStatus.OK : HttpStatus.CREATED);
    return result;
  }
}
