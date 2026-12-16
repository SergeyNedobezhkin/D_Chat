import type {
  AdminUserUpdateStatus,
  UpdateAdminUserRequest,
  UserRole,
} from "@d-chat/contracts";
import {
  ADMIN_USER_UPDATE_STATUSES,
  USER_ROLES,
} from "@d-chat/contracts";
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsIn,
  ValidateIf,
} from "class-validator";

export class UpdateAdminUserDto implements UpdateAdminUserRequest {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(["oauth"])
  approve?: "oauth";

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(USER_ROLES.length)
  @ArrayUnique()
  @IsIn([...USER_ROLES], { each: true })
  roles?: UserRole[];

  @ValidateIf((_, value) => value !== undefined)
  @IsIn([...ADMIN_USER_UPDATE_STATUSES])
  status?: AdminUserUpdateStatus;
}
