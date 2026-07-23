import type { LoginRequest } from "@d-chat/contracts";
import {
  IsEmail,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from "class-validator";

export class LoginDto implements LoginRequest {
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/)
  organizationSlug!: string;

  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsString()
  @Length(8, 256)
  password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  deviceName?: string;
}
