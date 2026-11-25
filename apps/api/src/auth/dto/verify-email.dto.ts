import type { VerifyEmailRequest } from "@d-chat/contracts";
import { Transform } from "class-transformer";
import { IsString, Matches } from "class-validator";

const trim = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

export class VerifyEmailDto implements VerifyEmailRequest {
  @Transform(trim)
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  challenge!: string;

  @Transform(trim)
  @IsString()
  @Matches(/^\d{8}$/)
  code!: string;
}
