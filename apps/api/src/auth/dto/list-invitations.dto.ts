import type {
  InvitationStatus,
  ListInvitationsQuery,
} from "@d-chat/contracts";
import { Transform, Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

const trim = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

export class ListInvitationsQueryDto implements ListInvitationsQuery {
  @IsOptional()
  @IsIn(["PENDING", "ACCEPTED", "REVOKED", "EXPIRED"])
  status?: InvitationStatus;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;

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
