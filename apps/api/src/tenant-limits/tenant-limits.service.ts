import type {
  TenantLimits,
  UpdateTenantLimitsRequest,
} from "@d-chat/contracts";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { RedisService } from "../redis/redis.service";

interface CachedLimits {
  expiresAt: number;
  value: TenantLimits;
}

@Injectable()
export class TenantLimitsService {
  private readonly cache = new Map<string, CachedLimits>();
  private readonly cacheTtlMs: number;
  private readonly defaults: TenantLimits;

  constructor(
    config: ConfigService,
    private readonly redis: RedisService,
  ) {
    this.cacheTtlMs = config.getOrThrow<number>(
      "TENANT_LIMIT_CACHE_TTL_MS",
    );
    this.defaults = {
      messageMaxCharacters: config.getOrThrow<number>(
        "TENANT_LIMIT_MESSAGE_MAX_CHARACTERS",
      ),
      pageMaxItems: config.getOrThrow<number>(
        "TENANT_LIMIT_PAGE_MAX_ITEMS",
      ),
      socketMessagesPerMinute: config.getOrThrow<number>(
        "TENANT_LIMIT_SOCKET_MESSAGES_PER_MINUTE",
      ),
      socketReadsPerMinute: config.getOrThrow<number>(
        "TENANT_LIMIT_SOCKET_READS_PER_MINUTE",
      ),
      socketRoomChangesPerMinute: config.getOrThrow<number>(
        "TENANT_LIMIT_SOCKET_ROOM_CHANGES_PER_MINUTE",
      ),
      typingEventsPerTenSeconds: config.getOrThrow<number>(
        "TENANT_LIMIT_TYPING_EVENTS_PER_TEN_SECONDS",
      ),
      socketMaxInFlight: config.getOrThrow<number>(
        "TENANT_LIMIT_SOCKET_MAX_IN_FLIGHT",
      ),
      outboxMaxBacklog: config.getOrThrow<number>(
        "TENANT_LIMIT_OUTBOX_MAX_BACKLOG",
      ),
    };
  }

  async get(tenantId: string): Promise<TenantLimits> {
    const cached = this.cache.get(tenantId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const override =
      (await this.redis.getJson<Partial<TenantLimits>>(this.key(tenantId))) ??
      {};
    const value = this.mergeValid(override);
    this.cache.set(tenantId, {
      value,
      expiresAt: Date.now() + this.cacheTtlMs,
    });
    return value;
  }

  async update(
    tenantId: string,
    update: UpdateTenantLimitsRequest,
  ): Promise<TenantLimits> {
    const current = await this.get(tenantId);
    const value = this.mergeValid({ ...current, ...update });
    await this.redis.setJsonPersistent(this.key(tenantId), value);
    this.cache.set(tenantId, {
      value,
      expiresAt: Date.now() + this.cacheTtlMs,
    });
    return value;
  }

  private mergeValid(override: Partial<TenantLimits>): TenantLimits {
    const result = { ...this.defaults };
    for (const key of Object.keys(result) as (keyof TenantLimits)[]) {
      const candidate = override[key];
      if (Number.isSafeInteger(candidate) && (candidate ?? 0) > 0) {
        result[key] = candidate as number;
      }
    }
    return result;
  }

  private key(tenantId: string): string {
    return `dchat:tenant-limits:${tenantId}`;
  }
}
