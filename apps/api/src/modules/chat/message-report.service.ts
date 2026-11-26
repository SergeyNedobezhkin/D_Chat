import {
  type MessageReportReason,
  type MessageReportStatus,
  type MessageReportView,
  type ReportMessageResponse,
} from "@d-chat/contracts";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { MessageReport } from "@prisma/client";
import { randomUUID } from "node:crypto";

import type { AuthPrincipal } from "../../common/auth-principal";
import { PrismaService } from "../../database/prisma.service";
import { ChatService } from "./chat.service";
import type { ReportMessageDto } from "./dto/chat.dto";

@Injectable()
export class MessageReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chats: ChatService,
  ) {}

  async report(
    principal: AuthPrincipal,
    messageId: string,
    input: ReportMessageDto,
    correlationId = randomUUID(),
  ): Promise<ReportMessageResponse> {
    const details = input.details ?? null;
    const clientNonce = input.clientNonce ?? null;
    return this.prisma.$transaction(async (transaction) => {
      // Serialize reports for a target so parallel identical requests return
      // the same row and only one audit record is written.
      const messages = await transaction.$queryRaw<
        Array<{ id: string; chatId: string; senderId: string | null }>
      >`
        SELECT id, "chatId", "senderId" FROM "Message"
        WHERE "tenantId" = ${principal.tenantId}::uuid
          AND id = ${messageId}::uuid
        FOR UPDATE
      `;
      const message = messages[0];
      if (!message) {
        throw new NotFoundException({
          code: "MESSAGE_NOT_FOUND",
          message: "Message not found.",
        });
      }
      await this.chats.assertMember(principal, message.chatId, transaction);
      if (message.senderId === principal.userId) {
        throw new BadRequestException({
          code: "SELF_REPORT_FORBIDDEN",
          message: "You cannot report your own message.",
        });
      }

      const existing = await transaction.messageReport.findUnique({
        where: {
          tenantId_reporterId_messageId: {
            tenantId: principal.tenantId,
            reporterId: principal.userId,
            messageId,
          },
        },
      });
      if (existing) {
        if (existing.reason !== input.reason || existing.details !== details) {
          throw new ConflictException({
            code: "REPORT_ALREADY_EXISTS",
            message: "You have already reported this message.",
          });
        }
        return { report: toPublicReport(existing), deduplicated: true };
      }

      const now = new Date();
      const report = await transaction.messageReport.create({
        data: {
          id: `report_${randomUUID()}`,
          tenantId: principal.tenantId,
          conversationId: message.chatId,
          messageId,
          reporterId: principal.userId,
          reason: input.reason,
          details,
          status: "open",
          clientNonce,
          createdAt: now,
          updatedAt: now,
        },
      });
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "message.report",
          resourceType: "message_report",
          resourceId: report.id,
          metadata: {
            requestId: correlationId,
            messageId,
            reason: input.reason,
          },
        },
      });
      return { report: toPublicReport(report), deduplicated: false };
    });
  }
}

function toPublicReport(report: MessageReport): MessageReportView {
  return {
    id: report.id,
    conversationId: report.conversationId,
    messageId: report.messageId,
    reporterId: report.reporterId,
    reason: report.reason as MessageReportReason,
    details: report.details,
    status: report.status as MessageReportStatus,
    resolution: report.resolution,
    reviewedBy: report.reviewedBy,
    clientNonce: report.clientNonce,
    createdAt: report.createdAt.toISOString(),
    updatedAt: report.updatedAt.toISOString(),
    resolvedAt: report.resolvedAt?.toISOString() ?? null,
  };
}
