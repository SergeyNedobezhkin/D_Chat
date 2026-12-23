import {
  MESSAGE_KINDS,
  MESSAGE_REACTION_EMOJIS,
  MESSAGE_REPORT_REASONS,
  MESSAGE_REPORT_STATUSES,
  type AdminReportReviewStatus,
  type CreateChatRequest,
  type ListAdminReportsQuery,
  type ListChatsQuery,
  type ListMessagesQuery,
  type MessageKind,
  type SendMessageRequest,
  type UpdateAdminReportRequest,
} from "@d-chat/contracts";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";

const trim = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

export class CreateChatDto implements CreateChatRequest {
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  clientNonce!: string;

  @IsIn(["GROUP", "DIRECT", "CHANNEL", "CLIENT"])
  type!: "GROUP" | "DIRECT" | "CHANNEL" | "CLIENT";

  @Transform(trim)
  @IsString()
  @Length(2, 100)
  @Matches(/^[^\u0000-\u001f\u007f]+$/)
  title!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID(undefined, { each: true })
  memberIds?: string[];
}

export class AddChatMemberDto {
  @IsUUID()
  userId!: string;
}

export class ReplacePinnedConversationsDto {
  @IsArray()
  @ArrayMaxSize(8)
  @IsUUID(undefined, { each: true })
  conversationIds!: string[];
}

export class PinConversationMessageDto {
  @IsUUID()
  messageId!: string;
}

export class ToggleMessageReactionDto {
  @IsIn([...MESSAGE_REACTION_EMOJIS])
  emoji!: (typeof MESSAGE_REACTION_EMOJIS)[number];

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  clientNonce?: string;
}

export class ReportMessageDto {
  @Transform(trim)
  @IsIn(["spam", "harassment", "sensitive", "data_leak", "other"])
  reason!: "spam" | "harassment" | "sensitive" | "data_leak" | "other";

  @ValidateIf((_object, value) => value !== undefined && value !== null && value !== "")
  @Transform(trim)
  @IsString()
  @Length(1, 1000)
  details?: string | null;

  @ValidateIf((_object, value) => value !== undefined && value !== null && value !== "")
  @Transform(trim)
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  clientNonce?: string | null;
}

export class ListAdminReportsQueryDto implements ListAdminReportsQuery {
  @IsOptional()
  @IsIn([...MESSAGE_REPORT_STATUSES])
  status?: (typeof MESSAGE_REPORT_STATUSES)[number];

  @IsOptional()
  @IsIn([...MESSAGE_REPORT_REASONS])
  reason?: (typeof MESSAGE_REPORT_REASONS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 30;
}

export class UpdateAdminReportDto implements UpdateAdminReportRequest {
  @Transform(trim)
  @IsIn(["reviewing", "resolved", "dismissed"])
  status!: AdminReportReviewStatus;

  @ValidateIf(
    (_object, value) => value !== undefined && value !== null && value !== "",
  )
  @Transform(trim)
  @IsString()
  @Length(1, 1000)
  resolution?: string | null;
}

export class UpdateConversationNotificationPreferencesDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(["all", "mentions", "muted"])
  mode?: "all" | "mentions" | "muted";

  @Type(() => Object)
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  callNotifications?: boolean;

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString()
  mutedUntil?: string | null;
}

export class ListMessagesQueryDto implements ListMessagesQuery {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit = 50;
}

export class ListChatsQueryDto implements ListChatsQuery {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit = 50;
}

export class SendMessageDto implements SendMessageRequest {
  @IsOptional()
  @IsIn([true, false])
  copyMedia?: boolean;

  @IsOptional()
  @IsUUID()
  mediaId?: string;

  @IsUUID()
  clientMessageId!: string;

  @IsOptional()
  @IsIn([...MESSAGE_KINDS])
  kind?: MessageKind;

  @IsOptional()
  @IsString()
  @MaxLength(1_000_000)
  text?: string;

  @IsOptional()
  @IsUUID()
  replyToMessageId?: string;

  @IsOptional()
  @IsUUID()
  forwardedFromMessageId?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class MarkMessageReadDto {
  @IsUUID()
  messageId!: string;
}
