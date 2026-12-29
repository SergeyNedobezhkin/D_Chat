import "reflect-metadata";

import { ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";

import { AppModule } from "./app.module";
import { RedisSocketIoAdapter } from "./realtime/redis-socket-io.adapter";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({
      // The API is exposed only on loopback or through Caddy on private Docker
      // networks. Trust forwarding headers only from those ingress addresses.
      trustProxy: ["loopback", "linklocal", "uniquelocal"],
      logger: {
        serializers: {
          req: (req: { method: string; url: string }) => ({ method: req.method, url: req.url.split("?")[0] }),
        },
      },
      bodyLimit: 2 * 1024 * 1024,
    }),
    { bufferLogs: true },
  );

  // Keep errors and rate-limit responses private as well as successful OAuth responses.
  app.getHttpAdapter().getInstance().addHook("onRequest", async (request, reply) => {
    if (request.routeOptions.url?.endsWith("/realtime/ticket")) {
      reply.header("cache-control", "private, no-store");
      if (request.url.includes("?") || request.headers["transfer-encoding"] || Number(request.headers["content-length"] ?? 0) !== 0)
        return reply.code(400).send({ message: "Invalid request" });
    }
    if (request.routeOptions.url?.endsWith("/notifications/subscriptions")) {
      reply.header("cache-control", "private, no-store");
      if (request.url.includes("?") || Number(request.headers["content-length"]) > 4096)
        return reply.code(400).send({ message: "Invalid subscription request" });
    }
    if (request.routeOptions.url?.endsWith("/profile") || request.routeOptions.url?.includes("/feature-flags") ||
        request.routeOptions.url?.endsWith("/admin/chats") || request.routeOptions.url?.endsWith("/admin/overview")) {
      reply.header("cache-control", "private, no-store");
    }
    if (request.url.startsWith("/api/v1/auth/recovery/")) {
      reply.header("referrer-policy", "no-referrer");
      reply.header("cache-control", "private, no-store");
      if (request.url.includes("?") || !(Number(request.headers["content-length"]) <= 4096) ||
          !/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] ?? "")) {
        return reply.code(400).send({ message: "Invalid recovery request" });
      }
    }
    if (/\/auth\/oauth\/(google|github)\//.test(request.url.split("?")[0] ?? "")) {
      reply.header("referrer-policy", "no-referrer");
      reply.header("cache-control", "private, no-store");
      if (request.url.includes("?") || Number(request.headers["content-length"]) > 8192) {
        return reply.code(400).send({ message: "Invalid OAuth request" });
      }
    }
  });

  // Defer reading multipart until the access guard and posting checks have run.
  app.getHttpAdapter().getInstance().addContentTypeParser("multipart/form-data", (request, _payload, done) => {
    if (request.method !== "POST" || (!request.routeOptions.url?.endsWith("/conversations/:chatId/media") && !request.routeOptions.url?.endsWith("/profile/avatar"))) {
      return done(Object.assign(new Error("Unsupported media type"), { statusCode: 415 }));
    }
    done(null, undefined);
  });

  const config = app.get(ConfigService);
  const origins = config
    .getOrThrow<string>("APP_ORIGIN")
    .split(",")
    .map((origin) => origin.trim());

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  });
  await app.register(rateLimit, {
    global: true,
    max: config.get<number>("RATE_LIMIT_MAX", 120),
    timeWindow: config.get<number>("RATE_LIMIT_WINDOW_MS", 60_000),
  });

  app.setGlobalPrefix(config.get<string>("API_PREFIX", "api/v1"));
  app.enableCors({
    credentials: true,
    exposedHeaders: ["Content-Range", "Accept-Ranges", "Content-Disposition"],
    origin: origins,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  const socketAdapter = new RedisSocketIoAdapter(app);
  await socketAdapter.connect(
    config.getOrThrow<string>("REDIS_URL"),
    config.getOrThrow<string>("SOCKET_IO_REDIS_PREFIX"),
  );
  app.useWebSocketAdapter(socketAdapter);
  app.enableShutdownHooks();

  const port = config.get<number>("PORT", 3001);
  await app.listen(port, "0.0.0.0");
}

void bootstrap();
