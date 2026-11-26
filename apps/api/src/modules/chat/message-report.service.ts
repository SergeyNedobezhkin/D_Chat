import {
  type AdminReportView,
  type ListAdminReportsResponse,
  type MessageReportReason,
  type MessageReportStatus,
  type MessageReportView,
  type ReportMessageResponse,
  type UpdateAdminReportResponse,
} from "@d-chat/contracts";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Message, MessageReport, Prisma, User } from "@prisma/client";
import { randomUUID } from "node:crypto";

import type { AuthPrincipal } from "../../common/auth-principal";
import { PrismaService } from "../../database/prisma.service";
import { decodeCursor, encodeCursor } from "./chat-cursor";
import { ChatService } from "./chat.service";
import type {
  ListAdminReportsQueryDto,
  ReportMessageDto,
  UpdateAdminReportDto,
} from "./dto/chat.dto";

const RESOURCE_ID_PATTERN = /^[A-Za-z0-9:_-]{1,100}$/;
const DEFAULT_RESOLUTION = "Решение принято администратором";

type AdminReportRecord = MessageReport & {
  message: Pick<Message, "id" | "text" | "chatId" | "senderId" | "createdAt">;
  reporter: Pick<User, "id" | "displayName" | "email">;
};

const adminReportInclude = {
  message: {
    select: {
      id: true,
      text: true,
      chatId: true,
      senderId: true,
      createdAt: true,
    },
  },
  reporter: {
    select: { id: true, displayName: true, email: true },
  },
} satisfies Prisma.MessageReportInclude;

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

  async list(
    principal: AuthPrincipal,
    input: ListAdminReportsQueryDto,
  ): Promise<ListAdminReportsResponse> {
    const cursor = input.cursor
      ? decodeCursor(input.cursor, "report")
      : undefined;
    const conditions: Prisma.MessageReportWhereInput[] = [
      { tenantId: principal.tenantId },
    ];
    if (input.status) conditions.push({ status: input.status });
    if (input.reason) conditions.push({ reason: input.reason });
    if (cursor) {
      conditions.push({
        OR: [
          { createdAt: { lt: cursor.at } },
          { createdAt: cursor.at, id: { lt: cursor.id } },
        ],
      });
    }

    const rows = await this.prisma.messageReport.findMany({
      where: { AND: conditions },
      include: adminReportInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      reports: page.map(toAdminReport),
      cursor:
        rows.length > input.limit && last
          ? encodeCursor("report", last.createdAt, last.id)
          : null,
    };
  }

  async review(
    principal: AuthPrincipal,
    reportId: string,
    input: UpdateAdminReportDto,
    correlationId: string = randomUUID(),
  ): Promise<UpdateAdminReportResponse> {
    if (!RESOURCE_ID_PATTERN.test(reportId)) {
      throw new BadRequestException({
        code: "INVALID_ID",
        message: "reportId has an invalid format.",
      });
    }
    const requestedResolution = input.resolution || null;
    const resolution =
      requestedResolution ??
      (input.status === "resolved" || input.status === "dismissed"
        ? DEFAULT_RESOLUTION
        : null);

    return this.prisma.$transaction(async (transaction) => {
      const locked = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "MessageReport"
        WHERE "tenantId" = ${principal.tenantId}::uuid AND id = ${reportId}
        FOR UPDATE
      `;
      if (!locked.length) {
        throw new NotFoundException({
          code: "REPORT_NOT_FOUND",
          message: "Report not found.",
        });
      }
      const current = await transaction.messageReport.findFirstOrThrow({
        where: { tenantId: principal.tenantId, id: reportId },
      });
      const now = new Date();
      const report = await transaction.messageReport.update({
        where: { id: current.id },
        data: {
          status: input.status,
          resolution,
          reviewedBy: principal.userId,
          updatedAt: now,
          resolvedAt:
            input.status === "resolved" || input.status === "dismissed"
              ? now
              : null,
        },
        include: adminReportInclude,
      });
      await transaction.auditLog.create({
        data: {
          tenantId: principal.tenantId,
          actorId: principal.userId,
          action: "admin.report.update",
          resourceType: "message_report",
          resourceId: report.id,
          metadata: {
            requestId: correlationId,
            before: current.status,
            after: input.status,
          },
        },
      });
      return { report: toAdminReport(report) };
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

function toAdminReport(report: AdminReportRecord): AdminReportView {
  return {
    id: report.id,
    reason: report.reason as MessageReportReason,
    details: report.details,
    status: report.status as MessageReportStatus,
    resolution: report.resolution,
    createdAt: report.createdAt.toISOString(),
    updatedAt: report.updatedAt.toISOString(),
    resolvedAt: report.resolvedAt?.toISOString() ?? null,
    message: {
      id: report.message.id,
      body: report.message.text ?? "",
      conversationId: report.message.chatId,
      senderId: report.message.senderId,
      createdAt: report.message.createdAt.toISOString(),
    },
    reporter: {
      id: report.reporter.id,
      displayName: report.reporter.displayName,
      email: report.reporter.email,
    },
  };
}
