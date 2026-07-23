import type {
  LogoutRequest,
  RefreshSessionRequest,
} from "@d-chat/contracts";
import { IsString, Length } from "class-validator";

export class RefreshSessionDto implements RefreshSessionRequest {
  @IsString()
  @Length(40, 256)
  refreshToken!: string;
}

export class LogoutDto implements LogoutRequest {
  @IsString()
  @Length(40, 256)
  refreshToken!: string;
}
