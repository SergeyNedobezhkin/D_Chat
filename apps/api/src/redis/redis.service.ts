import {
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";

@Injectable()
export class RedisService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis;

  constructor(config: ConfigService) {
    this.client = new Redis(config.getOrThrow<string>("REDIS_URL"), {
      lazyConnect: true,
      enableReadyCheck: true,
      maxRetriesPerRequest: 2,
    });
    this.client.on("error", (error: Error) => {
      this.logger.error(`Redis connection error: ${error.message}`);
    });
  }

  async onModuleInit(): Promise<void> {
    await this.client.connect();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.quit();
  }

  async ping(): Promise<string> {
    return this.client.ping();
  }

  async publish(channel: string, value: unknown): Promise<number> {
    return this.client.publish(channel, JSON.stringify(value));
  }

  async getJson<T>(key: string): Promise<T | null> {
    const value = await this.client.get(key);
    return value === null ? null : (JSON.parse(value) as T);
  }

  async setJson(
    key: string,
    value: unknown,
    ttlSeconds: number,
  ): Promise<void> {
    await this.client.set(key, JSON.stringify(value), "EX", ttlSeconds);
  }

  async setJsonPersistent(key: string, value: unknown): Promise<void> {
    await this.client.set(key, JSON.stringify(value));
  }

  async consume(key: string) {
    return this.client.getdel(key);
  }

  async delete(key: string): Promise<void> {
    await this.client.del(key);
  }

  async appendStream(
    stream: string,
    eventId: string,
    value: unknown,
    maxLength: number,
  ): Promise<string> {
    const result = await this.client.xadd(
      stream,
      "MAXLEN",
      "~",
      maxLength,
      "*",
      "eventId",
      eventId,
      "payload",
      JSON.stringify(value),
    );
    if (!result) {
      throw new Error("Redis did not acknowledge the stream append");
    }
    return result;
  }

  async consumeFixedWindow(
    key: string,
    max: number,
    windowSeconds: number,
  ): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    const result = (await this.client.eval(
      `
        local current = redis.call("INCR", KEYS[1])
        if current == 1 then
          redis.call("EXPIRE", KEYS[1], ARGV[1])
        end
        local ttl = redis.call("TTL", KEYS[1])
        return { current, ttl }
      `,
      1,
      key,
      windowSeconds,
    )) as [number, number];
    const [current, ttl] = result;

    return {
      allowed: current <= max,
      retryAfterSeconds: Math.max(ttl, 1),
    };
  }
}
