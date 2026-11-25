import type { AcceptInvitationRequest } from "@d-chat/contracts";
import { Transform } from "class-transformer";
import {
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateIf,
} from "class-validator";

const trim = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

const requiresLocalCredentials = (value: AcceptInvitationDto) =>
  (value.mode ?? "local") === "local";

export class AcceptInvitationDto implements AcceptInvitationRequest {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  token!: string;

  @IsOptional()
  @IsIn(["local", "existing"])
  mode?: "local" | "existing";

  @ValidateIf(requiresLocalCredentials)
  @Transform(trim)
  @IsString()
  @Length(2, 80)
  @Matches(/^[^\u0000-\u001f\u007f]+$/)
  displayName?: string;

  @ValidateIf(requiresLocalCredentials)
  @IsString()
  @Length(12, 128)
  password?: string;

  @Transform(trim)
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  clientNonce!: string;
}
