# D_Chat enterprise API scaffold

This package is an isolated NestJS/Fastify backend foundation for D_Chat. It
does not replace the current web runtime. It is intended to become the
enterprise API service once the repository enables npm workspaces.

## Included in the MVP foundation

- Fastify HTTP adapter with strict DTO validation, explicit CORS origins,
  security headers and a global request rate limit.
- PostgreSQL/Prisma multi-tenant data model.
- Short-lived HS256 JWT access tokens with issuer/audience validation.
- Opaque refresh tokens stored as SHA-256 hashes, one-time rotation, replay
  detection, family revocation, and a user token version for central logout.
- Global authentication and RBAC guards.
- Tenant-scoped chat queries, cursor pagination, idempotent message sends, and
  read receipts.
- Authenticated Socket.IO namespace `/chat` with tenant-qualified rooms.
- Transactional outbox records created in the same transaction as messages and
  read receipts.
- At-least-once outbox relay to the `dchat.domain-events` Redis channel.
- Critical message/read audit records created atomically with the mutation;
  generic mutation audit records intentionally omit request bodies.
- Liveness and dependency readiness endpoints.

## Security decisions

Refresh tokens are random opaque values and only their SHA-256 digest is kept
in PostgreSQL. A refresh token is valid exactly once. Reuse revokes its entire
family and increments `User.tokenVersion`, invalidating outstanding access
tokens on their next request. Access tokens expire after 15 minutes by default.

Every chat lookup includes both the authenticated tenant and membership. Socket
rooms use `tenant:{tenantId}:chat:{chatId}` and clients cannot provide a tenant
identifier. CRM events carry a tenant ID in their envelope and are written via
the same database transaction as the source aggregate.

For CRM-linked chats, event text and metadata are omitted unless
`Chat.crmContentSyncEnabled` is explicitly enabled. Consumers must also check
the event payload's `contentIncluded` flag.

The scaffold uses HS256 to remain deployable as one service. Before splitting
authentication into a separate service, move to asymmetric signing (EdDSA or
RS256), publish a JWKS endpoint, and store signing keys in a managed KMS.

`historyExportDisabled` is a server-side policy flag. Browser screenshot
prevention cannot be guaranteed by a PWA; client-side deterrence must never be
treated as a data-loss control.

## HTTP surface

All routes use the configurable `API_PREFIX` (`api/v1` by default).

| Method | Path | Authentication |
| --- | --- | --- |
| `POST` | `/auth/login` | Public |
| `POST` | `/auth/refresh` | Public |
| `POST` | `/auth/logout` | Access token |
| `POST` | `/auth/sessions/revoke-all` | Access token |
| `GET` | `/chats` | Access token + membership |
| `GET` | `/chats/:chatId/messages` | Access token + membership |
| `POST` | `/chats/:chatId/messages` | Access token + membership |
| `POST` | `/chats/:chatId/read` | Access token + membership |
| `GET` | `/health/live` | Public |
| `GET` | `/health/ready` | Public |

Socket clients connect to namespace `/chat` and provide the access token as
`auth.token`. Runtime event names and payloads live in
`@d-chat/contracts`.

## Transactional outbox and CRM

Domain events use a versioned envelope. The current relay publishes JSON to
Redis and marks an event published only after Redis acknowledges it. Consumers
must deduplicate by `event.id`, because delivery is at least once.

For production CRM webhooks, run a separate consumer of
`dchat.domain-events`. It should resolve each tenant's `WebhookEndpoint`,
calculate `HMAC-SHA256(timestamp + "." + rawBody)`, send the headers declared
in `@d-chat/contracts`, persist delivery attempts, and place terminal failures
in a dead-letter queue. Never perform outbound CRM HTTP calls inside the
message transaction.

## Local startup after workspace wiring

Copy `.env.example` to `.env`, provide PostgreSQL and Redis, then run from the
repository root:

```powershell
npm install
npm run contracts:build
npm run api:prisma:generate
npm run api:prisma:migrate
npm run api:dev
```

The root scripts and workspace declaration are intentionally not added by this
scaffold because this task owns only `apps/api/**` and
`packages/contracts/**`.

## Required production follow-ups

- Put secrets in Vault/KMS and add key rotation.
- Add stricter route-specific limits for login, refresh, message send, and
  typing events on top of the global API limit.
- Add a PostgreSQL row-level-security migration as defense in depth.
- Add file metadata, malware scanning, encrypted object storage, and signed
  download URLs before enabling attachments.
- Replace the Redis Pub/Sub transport with Redis Streams, NATS JetStream, or
  Kafka if replay and durable CRM consumption are required.
- Add OpenTelemetry traces and metrics using `event.id`/`correlationId`.
- Add WebSocket fan-out through a Redis Socket.IO adapter for multiple replicas.
