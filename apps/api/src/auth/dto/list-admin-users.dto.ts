import type {
  AdminUserStatus,
  ListAdminUsersQuery,
  UserRole,
} from "@d-chat/contracts";
import { ADMIN_USER_STATUSES, USER_ROLES } from "@d-chat/contracts";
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

export class ListAdminUsersQueryDto implements ListAdminUsersQuery {
  @IsOptional()
  @IsIn(["pending"])
  approval?: "pending";

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsIn([...ADMIN_USER_STATUSES])
  status?: AdminUserStatus;

  @IsOptional()
  @IsIn([...USER_ROLES])
  role?: UserRole;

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
