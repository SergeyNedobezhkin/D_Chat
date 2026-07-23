import {
  MESSAGE_KINDS,
  type ListMessagesQuery,
  type MessageKind,
  type SendMessageRequest,
} from "@d-chat/contracts";
import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";

export class ListMessagesQueryDto implements ListMessagesQuery {
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;
}

export class SendMessageDto implements SendMessageRequest {
  @IsUUID()
  clientMessageId!: string;

  @IsOptional()
  @IsIn([...MESSAGE_KINDS])
  kind?: MessageKind;

  @IsOptional()
  @IsString()
  @MaxLength(32_000)
  text?: string;

  @IsOptional()
  @IsUUID()
  replyToMessageId?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class MarkMessageReadDto {
  @IsUUID()
  messageId!: string;
}
