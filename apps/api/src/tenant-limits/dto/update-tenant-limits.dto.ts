import type { UpdateTenantLimitsRequest } from "@d-chat/contracts";
import { IsInt, IsOptional, Max, Min } from "class-validator";

export class UpdateTenantLimitsDto implements UpdateTenantLimitsRequest {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  messageMaxCharacters?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  pageMaxItems?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  socketMessagesPerMinute?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  socketReadsPerMinute?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  socketRoomChangesPerMinute?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  typingEventsPerTenSeconds?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(256)
  socketMaxInFlight?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  outboxMaxBacklog?: number;
}
