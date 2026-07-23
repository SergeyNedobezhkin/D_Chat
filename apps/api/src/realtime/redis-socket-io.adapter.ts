import { createAdapter } from "@socket.io/redis-adapter";
import { Logger } from "@nestjs/common";
import { IoAdapter } from "@nestjs/platform-socket.io";
import Redis from "ioredis";
import type { Server } from "socket.io";

export class RedisSocketIoAdapter extends IoAdapter {
  private readonly logger = new Logger(RedisSocketIoAdapter.name);
  private publisher?: Redis;
  private subscriber?: Redis;
  private adapterFactory?: ReturnType<typeof createAdapter>;

  async connect(redisUrl: string, keyPrefix: string): Promise<void> {
    const options = {
      lazyConnect: true,
      enableReadyCheck: true,
      maxRetriesPerRequest: null,
    };
    this.publisher = new Redis(redisUrl, options);
    this.subscriber = new Redis(redisUrl, options);
    this.publisher.on("error", (error: Error) => {
      this.logger.error(`Socket.IO Redis publisher error: ${error.message}`);
    });
    this.subscriber.on("error", (error: Error) => {
      this.logger.error(`Socket.IO Redis subscriber error: ${error.message}`);
    });
    await Promise.all([
      this.publisher.connect(),
      this.subscriber.connect(),
    ]);
    this.adapterFactory = createAdapter(this.publisher, this.subscriber, {
      key: keyPrefix,
      publishOnSpecificResponseChannel: true,
    });
  }

  override createIOServer(port: number, options?: unknown): Server {
    if (!this.adapterFactory) {
      throw new Error("Socket.IO Redis adapter is not connected");
    }
    const server = super.createIOServer(port, options) as Server;
    server.adapter(this.adapterFactory);
    return server;
  }

  override async close(server: Server): Promise<void> {
    await super.close(server);
    await Promise.allSettled([
      this.publisher?.quit(),
      this.subscriber?.quit(),
    ]);
  }
}
