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
  IsOptional,
} from "class-validator";

export class UpdateAdminUserDto implements UpdateAdminUserRequest {
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(USER_ROLES.length)
  @ArrayUnique()
  @IsIn([...USER_ROLES], { each: true })
  roles?: UserRole[];

  @IsOptional()
  @IsIn([...ADMIN_USER_UPDATE_STATUSES])
  status?: AdminUserUpdateStatus;
}
