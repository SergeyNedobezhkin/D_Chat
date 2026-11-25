import type { IssueInvitationRequest } from "@d-chat/contracts";
import { Transform } from "class-transformer";
import {
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";

const trim = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

export class IssueInvitationDto implements IssueInvitationRequest {
  @Transform(trim)
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(2, 80)
  @Matches(/^[^\u0000-\u001f\u007f]+$/)
  displayName?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(168)
  expiresInHours?: number;

  @IsOptional()
  @IsUUID()
  chatId?: string;
}
