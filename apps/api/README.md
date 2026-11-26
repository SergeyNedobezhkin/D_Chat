# D_Chat enterprise API scaffold

This package is the NestJS/Fastify enterprise backend for D_Chat. It remains
isolated from the current edge MVP runtime, but is wired into the repository
workspaces and shared `@d-chat/contracts` package.

## Included in the MVP foundation

- Fastify HTTP adapter with strict DTO validation, explicit CORS origins,
  security headers and a global request rate limit.
- PostgreSQL/Prisma multi-tenant data model.
- Short-lived HS256 JWT access tokens with issuer/audience validation.
- Opaque refresh tokens stored as SHA-256 hashes, one-time rotation, replay
  detection, family revocation, and a user token version for central logout.
- Email/password registration with payload-hash idempotency, Redis-backed
  abuse limits and atomic one-time email verification. No session is issued
  before verification. Owner bootstrap and OAuth remain separate migration
  steps.
- Global authentication and RBAC guards.
- Tenant-scoped chat queries, opaque keyset cursors for chats/messages,
  idempotent message sends with replies and authorized forwarding, and read receipts.
- Message reactions with an emoji allowlist, per-viewer aggregates, nonce/payload-hash
  idempotency, and atomic audit/outbox records.
- Message reports with tenant/member isolation, self-report prevention, repeat
  deduplication, and atomic audit records. Owner/admin report listing includes
  filters and keyset pagination; review updates are serialized and audited atomically.
- Owner/admin audit listing with action/actor filters, keyset pagination, actor
  details, safe metadata and tenant isolation.
- Owner/admin user listing with search, native role/status filters and keyset
  pagination, without exposing password hashes or token versions. Updates preserve
  owner-only role administration and last-owner safety, write atomic audit records
  and revoke sessions after real role/status changes.
- Authenticated Socket.IO namespace `/chat` with tenant-qualified rooms and
  the official Redis adapter for cross-replica fan-out.
- Runtime per-tenant limits stored in Redis and editable by tenant
  owner/admin; REST and realtime paths consume the same policy.
- Transactional outbox records created in the same transaction as messages and
  read receipts.
- Bounded-concurrency, at-least-once outbox relay with claim locks, publish
  timeouts, jittered exponential retry, terminal failure state and manual
  tenant-scoped replay.
- Durable Redis Stream `dchat.domain-events.stream`; the legacy
  `dchat.domain-events` Pub/Sub channel remains as a low-latency compatibility
  notification.
- Per-tenant outbox backlog protection and per-socket in-flight protection
  apply backpressure before PostgreSQL is overloaded.
- Critical message/read audit records created atomically with the mutation;
  generic mutation audit records intentionally omit request bodies.
- Liveness and dependency readiness endpoints.

## Security decisions

Refresh tokens are random opaque values and only their SHA-256 digest is kept
in PostgreSQL. A refresh token is valid exactly once. Reuse revokes its entire
family and increments `User.tokenVersion`, invalidating outstanding access
tokens on their next request. Access tokens expire after 15 minutes by default.

Registration uses Argon2 password hashes and `DCHAT_AUTH_SECRET` for keyed
nonce/code/rate-limit fingerprints. Email challenges and codes are never stored
in raw form. Resend requires `DCHAT_MAIL_PROVIDER=resend`,
`DCHAT_MAIL_API_KEY` and `DCHAT_MAIL_FROM`. Without them registration fails
closed with `EMAIL_NOT_CONFIGURED`; existing-account login remains available.

Every chat lookup includes both the authenticated tenant and membership. Socket
rooms use `tenant:{tenantId}:chat:{chatId}` and clients cannot provide a tenant
identifier. CRM events carry a tenant ID in their envelope and are written via
the same database transaction as the source aggregate.

Redis is trusted internal infrastructure. Run it on private networking with
TLS, ACLs and dedicated credentials; Socket.IO adapter traffic is not
application-level encrypted or signed.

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
| `POST` | `/auth/register` | Public |
| `POST` | `/auth/verify-email` | Public |
| `POST` | `/auth/login` | Public |
| `POST` | `/auth/refresh` | Public |
| `GET` | `/auth/me` | Access token |
| `POST` | `/auth/logout` | Access token |
| `POST` | `/auth/sessions/revoke-all` | Access token |
| `GET` | `/profile` | Access token |
| `PATCH` | `/profile` | Access token |
| `GET` | `/notifications/preferences` | Access token |
| `PATCH` | `/notifications/preferences` | Access token |
| `GET` | `/contacts?q=&limit=` | Access token |
| `POST` | `/contacts` | Access token + active user in the same tenant |
| `DELETE` | `/contacts?userId=` | Access token |
| `GET` | `/users/search?q=&limit=` | Access token |
| `GET` | `/pinned-conversations` | Access token + membership |
| `PUT` | `/pinned-conversations` | Access token + membership |
| `GET` | `/conversations/:conversationId/notification-preferences` | Access token + membership |
| `PATCH` | `/conversations/:conversationId/notification-preferences` | Access token + membership |
| `DELETE` | `/conversations/:conversationId/notification-preferences` | Access token + membership |
| `GET` | `/conversations/:conversationId/pin` | Access token + membership |
| `PUT` | `/conversations/:conversationId/pin` | Access token + pin management |
| `DELETE` | `/conversations/:conversationId/pin` | Access token + pin management |
| `POST` | `/conversations/:conversationId/messages/:messageId/reactions` | Access token + posting membership |
| `POST` | `/messages/:messageId/report` | Access token + membership |
| `GET` | `/admin/reports?status=&reason=&cursor=&limit=` | Owner/admin |
| `PATCH` | `/admin/reports/:reportId` | Owner/admin |
| `GET` | `/admin/audit?action=&actorId=&cursor=&limit=` | Owner/admin |
| `GET` | `/admin/users?q=&status=&role=&cursor=&limit=` | Owner/admin |
| `PATCH` | `/admin/users/:userId` | Owner/admin; roles and privileged users require owner |
| `POST` | `/chats` | Access token |
| `GET` | `/chats` | Access token + membership |
| `GET` | `/chats/page?cursor=&limit=` | Access token + membership |
| `POST` | `/chats/:chatId/members` | Access token + membership management |
| `DELETE` | `/chats/:chatId/members/:userId` | Access token + membership management |
| `DELETE` | `/chats/:chatId` | Chat owner or workspace owner/admin |
| `GET` | `/chats/:chatId/messages` | Access token + membership |
| `POST` | `/chats/:chatId/messages` | Access token + membership |
| `POST` | `/chats/:chatId/read` | Access token + membership |
| `GET` | `/tenant/limits` | Owner/admin |
| `PUT` | `/tenant/limits` | Owner/admin |
| `POST` | `/operations/outbox/:eventId/retry` | Owner/admin/security admin |
| `GET` | `/health/live` | Public |
| `GET` | `/health/ready` | Public |

Socket clients connect to namespace `/chat` and provide the access token as
`auth.token`. Runtime event names and payloads live in
`@d-chat/contracts`. The default transport is WebSocket-only, so a stateless
ingress can balance reconnects across replicas. If
`SOCKET_IO_ALLOW_POLLING=true`, the ingress must also provide Socket.IO session
affinity.

`GET /chats` is retained for compatibility and returns the first page as an
array. New clients should use `GET /chats/page`. Cursors are opaque and encode
the stable `(updatedAt,id)` or `(createdAt,id)` boundary. Message pagination
continues to accept the previous UUID cursor format during migration.

Tenant limits have safe environment defaults and are persisted under the
tenant-qualified Redis key `dchat:tenant-limits:{tenantId}`. Replicas cache the
policy briefly (`TENANT_LIMIT_CACHE_TTL_MS`, five seconds by default), so
updates converge without putting a Redis read on every typing event.
Chat summary pages cap the embedded participant preview at 100 and expose
`participantCount`/`participantsTruncated`, preventing large channels from
inflating every inbox response.

## Transactional outbox and CRM

Domain events use a versioned envelope. The relay first appends JSON to the
durable Redis Stream, then publishes the compatibility notification, and marks
an event published only after Redis acknowledges both operations. Consumers
must deduplicate by `event.id`, because delivery is at least once and a timeout
can occur after Redis accepted an append.

The relay claims rows with replica-specific lock IDs. Abandoned claims become
eligible after `OUTBOX_LOCK_TIMEOUT_SECONDS`. Publishing uses bounded
concurrency, a strict timeout, jittered exponential retry and a configurable
maximum attempt count. Terminal `FAILED` events are visible to operations and
can be requeued through the tenant-scoped retry endpoint. When a tenant reaches
`outboxMaxBacklog`, new event-producing mutations fail fast with
`OUTBOX_BACKPRESSURE` instead of growing an unbounded queue.

For production CRM webhooks, run a separate consumer group on
`dchat.domain-events.stream`. It should resolve each tenant's `WebhookEndpoint`,
calculate `HMAC-SHA256(timestamp + "." + rawBody)`, send the headers declared
in `@d-chat/contracts`, persist delivery attempts, and place terminal failures
in a dead-letter queue. Never perform outbound CRM HTTP calls inside the
message transaction.

## Local startup

Copy `.env.example` to `.env`, provide PostgreSQL and Redis, then run from the
repository root:

```powershell
npm install
npm run contracts:build
npm run api:prisma:generate
npm run api:prisma:migrate
npm run api:dev
```

Для полного контейнерного запуска, включая reviewable `prisma migrate
deploy` job, healthchecks, persistent volumes и Workerd web runtime, смотрите
[`../../docs/docker.md`](../../docs/docker.md). API image запускается
непривилегированным пользователем и не содержит Prisma migration CLI;
миграции выполняет отдельный одноразовый image до старта API.

## Parity и integration-проверка

Фактические различия Edge и NestJS зафиксированы в
[`../../docs/backend-parity.md`](../../docs/backend-parity.md). Для локальной
проверки на реальных PostgreSQL и Redis из корня репозитория:

```powershell
docker compose -p d-chat -f docker-compose.yml -f apps/api/test/docker-compose.integration.yml up -d --build --wait --wait-timeout 180 api mail-capture
npm run api:test:integration
```

Тест использует локальные credentials из `.env`, создаёт отдельного tenant с
уникальной меткой и удаляет только его данные. Проверяются readiness обеих
зависимостей, регистрация и одноразовое подтверждение email, идемпотентность,
пять попыток, истечение кода, смена credential, параллельное подтверждение,
сбой доставки, вход, refresh rotation, logout/revoke и replay defense, текущий
пользователь, базовый профиль с audit, tenant-scoped чаты и сообщения, личные
pins, настройки уведомлений чата, pinned topics и реакции с nonce/payload hash,
агрегатами и параллельными toggle, жалобы с дедупликацией, admin review с
пагинацией и параллельными PATCH, admin audit и admin users с фильтрами,
пагинацией и tenant isolation, admin user updates с owner safety, audit,
session revocation и параллельными изменениями, а также tenant limits в Redis.
Тестовый mail capture доступен только во внутренней
Docker-сети и не отправляет реальные письма. Override не используется обычным
запуском. Тест не предназначен для внешней или production БД.

## Required production follow-ups

- Put secrets in Vault/KMS and add key rotation.
- Add a dedicated login/refresh abuse-prevention policy in front of the
  authenticated per-tenant limits.
- Add a PostgreSQL row-level-security migration as defense in depth.
- Add file metadata, malware scanning, encrypted object storage, and signed
  download URLs before enabling attachments.
- Move the domain stream to NATS JetStream or Kafka when multi-region replay,
  long retention or independently scaled consumer groups exceed Redis Stream
  capacity.
- Add OpenTelemetry traces and metrics using `event.id`/`correlationId`.
- Load-test channel membership fan-out and move to Socket.IO sharded Pub/Sub
  when Redis Cluster is introduced.
