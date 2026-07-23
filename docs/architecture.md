# Архитектура D_Chat

## 1. Решение для текущего MVP

Репозиторий содержит два намеренно разделённых server surface.

```mermaid
flowchart LR
  PWA["React / Vinext PWA"] --> EDGE["Sites Worker + edge API"]
  EDGE --> D1[("D1: MVP data")]
  EDGE --> PUSH["Web Push"]

  PWA -. "target enterprise path" .-> API["NestJS / Fastify API"]
  API --> PG[("PostgreSQL")]
  API --> REDIS[("Redis")]
  API --> OBJ[("S3 / MinIO")]
  API --> WS["Socket.IO"]
  PG --> OUTBOX["Transactional outbox"]
  OUTBOX --> BUS["Durable event bus"]
  BUS --> CRM["CRM adapters / webhooks"]
```

Edge API нужен для deployable MVP и не должен развиваться во второй
полноценный backend. После готовности enterprise API web переключается на
`@d-chat/contracts`, а edge routes остаются BFF/proxy либо удаляются.

## 2. Границы данных

- `tenantId` присутствует во всех tenant-owned записях.
- Любой запрос к чату проверяет одновременно tenant, пользователя и membership.
- Заказчик имеет `accountType=CUSTOMER/GUEST` и членство только во внешних
  чатах. Знание UUID чата не даёт доступ.
- Клиентский и внутренний контуры различаются policy, а не только цветом UI.
- Audit и outbox создаются в транзакции с критичными мутациями там, где
  требуется гарантированная трассируемость.

## 3. Аутентификация и сессии

Для Sites MVP identity приходит только из доверенных
`oai-authenticated-user-*` заголовков. Публично доступный origin не должен
иметь возможность самостоятельно подставлять эти заголовки.

Enterprise API использует:

- access JWT: 15 минут, issuer/audience/type/version validation;
- opaque refresh: 384-bit random value;
- хранение только SHA-256 digest;
- one-time rotation и token family;
- replay detection с отзывом family и увеличением `tokenVersion`;
- централизованный revoke-all.

Production-цель — корпоративный OIDC/SSO. Password login в scaffold предназначен
для локальной вертикальной проверки.

## 4. Realtime

- Клиент подключается к `/chat` с access token в Socket.IO `auth`.
- Gateway повторно проверяет tenant, status и `tokenVersion`.
- Room всегда формируется сервером:
  `tenant:{tenantId}:chat:{chatId}`.
- Join, send, read и typing вызывают membership check.
- Для нескольких реплик требуется Redis adapter и sticky-session-free ingress.

## 5. CRM events

События имеют versioned envelope:

```json
{
  "id": "event-uuid",
  "type": "chat.message.created.v1",
  "schemaVersion": 1,
  "tenantId": "tenant-uuid",
  "aggregateType": "message",
  "aggregateId": "message-uuid",
  "occurredAt": "2026-07-23T18:00:00.000Z",
  "actorId": "user-uuid",
  "correlationId": "request-uuid",
  "payload": {}
}
```

Outbox row создаётся в одной транзакции с сообщением. Consumer обязан
дедуплицировать по `event.id`. CRM HTTP вызов никогда не выполняется внутри
message transaction.

Политика содержимого:

- `restricted`: metadata-only;
- `confidential`: metadata-only по умолчанию;
- `standard`: текст можно включать только при активной CRM-привязке и явном
  разрешении tenant/chat policy.

Webhook delivery требует HMAC signature, timestamp/replay window, журнал
попыток, exponential backoff и DLQ.

## 6. PWA и offline

Service worker:

- кэширует offline page, PWA icons и versioned static chunks;
- не кэширует HTML, API, auth, chat, CRM и ответы с credentials;
- скрывает preview сообщения в push по умолчанию;
- разрешает notification URL только same-origin.

Offline composer в следующем срезе может хранить локальную очередь только в
зашифрованном IndexedDB и отправлять её с `clientMessageId`. История сообщений
не должна становиться browser cache.

## 7. Security headers и DLP

Worker выставляет `frame-ancestors 'none'`, `X-Frame-Options: DENY`,
`nosniff`, HSTS на HTTPS, no-referrer и закрытый Permissions Policy.

В PWA невозможно надёжно запретить системный screenshot. Допустимые меры:

- персонализированный watermark;
- минимальная выдача данных по роли;
- запрет export/download на сервере;
- короткий гостевой TTL;
- аудит просмотра и скачивания;
- MDM/native wrapper для устройств, где screenshot block является
  обязательным контролем.

## 8. MVP и последующие этапы

### MVP

- auth/session revoke;
- direct/group/client chat;
- delivery/read receipts;
- push и installable PWA;
- tenant/RBAC/audit;
- CRM outbox и один webhook adapter;
- attachments только после quarantine/AV pipeline.

### После MVP

- threads, mentions и advanced search;
- voice/video через WebRTC + TURN;
- legal hold, retention policies и eDiscovery;
- multi-region presence/fan-out;
- E2EE для выбранных контуров с отдельной key-management моделью.
