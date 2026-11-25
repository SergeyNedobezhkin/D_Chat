import type { UpdateProfileRequest } from "@d-chat/contracts";
import { Transform } from "class-transformer";
import { IsString, Length } from "class-validator";

export class UpdateProfileDto implements UpdateProfileRequest {
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @Length(2, 80)
  displayName!: string;
}
