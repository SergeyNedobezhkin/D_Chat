import type {
  ListAdminReportsResponse,
  ReportMessageResponse,
  UpdateAdminReportResponse,
} from "@d-chat/contracts";
import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";

import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import {
  ListAdminReportsQueryDto,
  ReportMessageDto,
  UpdateAdminReportDto,
} from "./dto/chat.dto";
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

@Roles("OWNER", "ADMIN")
@Controller("admin/reports")
export class AdminMessageReportController {
  constructor(private readonly reports: MessageReportService) {}

  @Get()
  list(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: ListAdminReportsQueryDto,
  ): Promise<ListAdminReportsResponse> {
    return this.reports.list(user, query);
  }

  @Patch(":reportId")
  @AtomicAudit()
  review(
    @CurrentUser() user: AuthPrincipal,
    @Param("reportId") reportId: string,
    @Body() body: UpdateAdminReportDto,
    @Req() request: FastifyRequest,
  ): Promise<UpdateAdminReportResponse> {
    return this.reports.review(user, reportId, body, String(request.id));
  }
}
