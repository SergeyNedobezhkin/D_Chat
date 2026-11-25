import type { RegisterRequest } from "@d-chat/contracts";
import { Transform } from "class-transformer";
import {
  IsEmail,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from "class-validator";

const trim = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

export class RegisterDto implements RegisterRequest {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/)
  organizationSlug?: string;

  @Transform(trim)
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @Transform(trim)
  @IsString()
  @Length(2, 80)
  @Matches(/^[^\u0000-\u001f\u007f]+$/)
  displayName!: string;

  @IsString()
  @Length(12, 128)
  password!: string;

  @Transform(trim)
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  clientNonce!: string;
}
