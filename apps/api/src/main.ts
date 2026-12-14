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
      logger: true,
      bodyLimit: 2 * 1024 * 1024,
    }),
    { bufferLogs: true },
  );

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
