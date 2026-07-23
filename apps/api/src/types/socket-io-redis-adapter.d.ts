declare module "@socket.io/redis-adapter" {
  import type Redis from "ioredis";
  import type { Namespace } from "socket.io";
  import type { Adapter } from "socket.io-adapter";

  interface RedisAdapterOptions {
    key?: string;
    publishOnSpecificResponseChannel?: boolean;
    requestsTimeout?: number;
  }

  export function createAdapter(
    publisher: Redis,
    subscriber: Redis,
    options?: RedisAdapterOptions,
  ): (namespace: Namespace) => Adapter;
}
