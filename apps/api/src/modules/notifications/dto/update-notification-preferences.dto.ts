import type { UpdateNotificationPreferencesRequest } from "@d-chat/contracts";
import { Type } from "class-transformer";
import { IsBoolean, ValidateIf } from "class-validator";

export class UpdateNotificationPreferencesDto
  implements UpdateNotificationPreferencesRequest
{
  @Type(() => Object)
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  pushEnabled?: boolean;

  @Type(() => Object)
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  messageNotifications?: boolean;

  @Type(() => Object)
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  callNotifications?: boolean;

  @Type(() => Object)
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  showPreviews?: boolean;

  @Type(() => Object)
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  soundEnabled?: boolean;
}
