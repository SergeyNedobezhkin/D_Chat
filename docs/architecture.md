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
  API --> REDIS[("Redis: limits / rate limits")]
  API --> OBJ[("S3 / MinIO")]
  API --> WS["Socket.IO replicas"]
  WS --> ADAPTER["Redis Socket.IO adapter"]
  ADAPTER --> REDIS
  PG --> OUTBOX["Transactional outbox"]
  OUTBOX --> BUS["Redis Stream / durable event bus"]
  BUS --> CRM["CRM adapters / webhooks"]
```

Решение о консолидации зафиксировано: `apps/api` на NestJS/Fastify — единственный
целевой backend и будущий модульный монолит продукта. Edge API остаётся рабочим
продуктовым контуром только на время поэтапной миграции.

До завершения перехода новые backend-функции добавляются только в `apps/api` в
рамках согласованных этапов миграции. В Edge API допускаются только критические
исправления и изменения, необходимые для совместимости перехода; параллельная
реализация новых функций в обоих контурах прекращается. После готовности
enterprise API web переключается на `@d-chat/contracts`, а edge routes остаются
BFF/proxy либо удаляются отдельным подтверждённым этапом.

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
- Все реплики используют официальный Socket.IO Redis adapter с отдельными
  publisher/subscriber connections и tenant-qualified rooms. Broadcast,
  созданный на одной реплике, доставляется локальным клиентам остальных
  реплик.
- По умолчанию разрешён только WebSocket transport, поэтому ingress не требует
  sticky sessions. При включении HTTP long-polling affinity становится
  обязательной.
- Redis rate limit разделён по tenant/user/event. Дополнительный per-socket
  `maxInFlight` не позволяет одному соединению накопить неограниченное число
  конкурентных PostgreSQL операций.
- Лимиты обновляются owner/admin через `/tenant/limits`, хранятся в Redis и
  расходятся по репликам не более чем за короткий cache TTL.

Redis для realtime считается доверенной внутренней инфраструктурой: private
network, TLS, ACL и отдельный channel prefix обязательны.

## 5. Пагинация и read model

- Новый `GET /chats/page` и история сообщений используют opaque keyset cursor,
  а не `OFFSET`.
- Граница сортировки составная: `(updatedAt,id)` для чатов и
  `(createdAt,id)` для сообщений. Это исключает пропуски при одинаковом
  timestamp и сохраняет стабильное время запроса на глубокой истории.
- Старый `GET /chats` остаётся совместимым first-page endpoint; UUID cursor
  сообщений принимается на время миграции клиентов.
- Unread counts вычисляются одним tenant-scoped агрегатным запросом по странице,
  вместо N+1 `COUNT` запросов.
- В summary чата участники ограничены preview из 100 записей; полный размер и
  факт усечения передаются отдельно, чтобы крупный канал не раздувал inbox.
- PostgreSQL indexes повторяют tenant/chat/sort/id access path.

## 6. CRM events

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

Outbox row создаётся в одной транзакции с сообщением. Несколько relay-реплик
конкурентно claim-ят строки через lock ID; stale lock восстанавливается.
Публикация ограничена по concurrency и timeout, использует exponential backoff
с jitter и terminal `FAILED` state. Операционный endpoint позволяет повторно
поставить failed event в очередь только внутри tenant.

Основной транспорт — Redis Stream `dchat.domain-events.stream`; Pub/Sub
сохраняется как low-latency compatibility signal. Consumer обязан
дедуплицировать по `event.id`. CRM HTTP вызов никогда не выполняется внутри
message transaction.

Tenant policy `outboxMaxBacklog` включает fail-fast backpressure до открытия
message transaction. Это сохраняет PostgreSQL и CRM-контур управляемыми при
деградации транспорта.

Политика содержимого:

- `restricted`: metadata-only;
- `confidential`: metadata-only по умолчанию;
- `standard`: текст можно включать только при активной CRM-привязке и явном
  разрешении tenant/chat policy.

Webhook delivery требует HMAC signature, timestamp/replay window, журнал
попыток, exponential backoff и DLQ.

## 7. PWA и offline

Service worker:

- кэширует offline page, PWA icons и versioned static chunks;
- не кэширует HTML, API, auth, chat, CRM и ответы с credentials;
- скрывает preview сообщения в push по умолчанию;
- разрешает notification URL только same-origin.

Offline composer в следующем срезе может хранить локальную очередь только в
зашифрованном IndexedDB и отправлять её с `clientMessageId`. История сообщений
не должна становиться browser cache.

## 8. Security headers и DLP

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

## 9. MVP и последующие этапы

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

## Функции организации в NestJS preview · TASK-007

Миграция 23 добавляет TenantFeatureFlag. Составной ключ (tenantId, key) допускает одну запись на функцию.
Значение enabled обязательно. updatedBy ссылается на пользователя той же организации.
При отсутствии записи настройка включена, updatedAt и updatedBy равны null.

- GET /api/v1/feature-flags возвращает три boolean по ключам voice_messages, video_messages и message_forwarding.
  Это разрешения уровня организации с учётом среды. Членство и canPost проверяются отдельно для каждого чата.
- GET /api/v1/admin/feature-flags возвращает OWNER или ADMIN массив flags с key, name, description, scope tenant,
  enabled, effectiveEnabled, updatedAt и updatedBy (UUID). Идентификатор организации берётся из сессии.
- PATCH /api/v1/admin/feature-flags/:key принимает только JSON с одним полем enabled типа boolean.
  Ответ совпадает с формой списка. Параметры запроса запрещены. Работают прежние проверки ACTIVE и RBAC.

В транзакции обновления строка Tenant блокируется FOR NO KEY UPDATE. Это сериализует изменения даже при
отсутствии записи. Для одного ключа действует последнее по порядку блокировки значение. Идентичное значение
не обновляет дату и не создаёт аудит. Изменение и admin.feature_flag.update атомарны. В аудит попадают
tenant, actor, feature_flag, key, enabled и requestId. Сессии и роли не меняются.

Отключённая пересылка возвращает 403 FEATURE_DISABLED до чтения источника и копирования объекта.
Запись требует одновременного разрешения организации, списка preview, соответствующего переключателя
окружения и чата. При фиксации записи или пересылки сервер повторно читает политику под FOR SHARE.
При отказе используются прежние механизмы компенсации хранилища. История и скачивание остаются доступными
по прежним правам. Отключение записи не блокирует обычные файлы и аватары.

Проверки на одноразовых БД после сборки API — node --test apps/api/test/flags-upgrade.mjs и
node --test apps/api/test/flags-integration.mjs. Второй набор запускает API на 13307 для случайного
разрешённого tenant в окружении integration CI с mail capture. Основной API сохраняет пустой allowlist.

## TASK-008 · Обзор организации · 2026-12-23

В NestJS preview GET /api/v1/admin/overview доступен OWNER и ADMIN активной организации.
Организация определяется сессией. Запрос не принимает параметры и тело. В ответе поле
`overview` соответствует AdminOverview из packages/contracts/src/admin-overview.ts.

- generatedAt задаёт единое серверное время в ISO. В counts пользователи ACTIVE, INVITED,
  SUSPENDED и REVOKED подсчитываются отдельно. chatsTotal включает все чаты организации.
- invitesPending считает PENDING со сроком строго позже generatedAt. reportsOpen включает
  open и reviewing. messages24h считает все сохранённые Message с createdAt начиная с
  generatedAt минус 24 часа включительно, в том числе системные и помеченные удалёнными.
- featureFlags содержит три настройки TASK-007 с enabled и effectiveEnabled. recentAudit
  ограничен шестью событиями по убыванию occurredAt и id. Доступны только id, action,
  actorName и occurredAt. Без автора actorName равен null.

Запросы выполняются параллельно без общей транзакции. При одновременных изменениях
цифры могут относиться к немного разным состояниям БД. Для биллинга, мониторинга
production и юридически значимых отчётов сводка не предназначена. Новых миграций нет.
В изолированной среде integration CI после сборки и deploy проверка запускается командой
`node --test apps/api/test/overview-integration.mjs`.

## TASK-009 · Каталог чатов · 2026-12-23

В NestJS preview GET /api/v1/admin/chats возвращает `{chats, cursor}` по контракту
packages/contracts/src/admin-chats.ts. Активным OWNER и ADMIN активной организации
видны все её чаты. Членство не требуется и не добавляется. Обычный GET /chats и
доступ к переписке по-прежнему зависят от членства.

- q после trim содержит до 100 символов. Поиск подстроки без учёта регистра идёт
  только по title. Пустая строка снимает фильтр. Процент, подчёркивание и обратная
  косая черта ищутся буквально.
- type принимает DIRECT, GROUP, CHANNEL, CLIENT. scope принимает INTERNAL, EXTERNAL.
  Учитывается регистр. Это фильтры существующих строк. Создание CLIENT и внешний
  доступ в рамках TASK-009 не реализованы.
- limit от 1 до 100, по умолчанию 30. Непрозрачный cursor вида admin-chat версии 1
  ограничен 512 символами. Повторные и неизвестные параметры, тело и Transfer-Encoding
  отклоняются. Порядок createdAt DESC, id DESC. В следующую выборку попадают только
  пары строго меньше последней возвращённой. При отсутствии продолжения cursor равен null.
- Элемент содержит id, исходный title или null, type, scope, createdAt и updatedAt чата,
  memberCount по ChatMember, messageCount по сохранённым Message, lastMessageAt по
  MAX(Message.createdAt) либо null. SYSTEM и помеченные удалёнными сообщения учитываются.
  Тексты, списки участников и содержимое вложений не запрашиваются.

Выбирается до limit + 1 строк Chat. Для непустой страницы выполняются две группировки
по организации и ID только возвращаемых чатов. Чтения без общей транзакции могут временно
расходиться при параллельной записи. Каталог не даёт гарантий для биллинга или мониторинга.
Специального индекса (tenantId, createdAt, id) нет. Нагрузочный предел не проверялся.
Схема и миграции не менялись. Для одноразовой БД и API в окружении integration CI
используется `node --test apps/api/test/admin-chats-integration.mjs`.
## TASK-010 · CLIENT в NestJS preview

POST /chats принимает type CLIENT, title, clientNonce и необязательные memberIds.
Сервер назначает EXTERNAL. Создатель получает OWNER и canPost. Начальный состав и
POST /chats/:id/members допускают только активных внутренних пользователей организации.
Действуют прежние пределы размера, контроль clientNonce, audit и outbox.
Для управления составом и выдачи внешнего приглашения требуется членство и роль
OWNER/ADMIN в чате или организации. DELETE /chats/:id/members/:userId снимает одно
членство. Удалять чат может владелец или администратор организации с доступом к чату.

CUSTOMER читает список, страницу, чат, историю, личные закрепы и настройки только
при членстве GUEST в CLIENT/EXTERNAL. Отправка текста, ответа, реакции и загрузка
файла требуют canPost. Применяются прежние проверки записи, выдачи и доступности media.
Между разными чатами с участием CLIENT запрещены пересылка и копирование вложений.
У клиента нет каталога сотрудников, контактов и административных API.

### Проверка изменения схемы TASK-010-CHANGE-01

Миграция 24 одним ALTER TABLE заменяет CHECK TenantFeatureFlag_key_check.
К прежним voice_messages, video_messages и message_forwarding добавлен external_guests.
Таблицы, индексы и Prisma schema прежние. При отсутствии строки значение true.
GET /feature-flags отдаёт эффективные права. GET /admin/feature-flags и
PATCH /admin/feature-flags/external_guests требуют OWNER/ADMIN и используют прежние
правила аудита, записи только при изменении и блокировки tenant.

После сборки API на одноразовых сервисах CI запустите
`node --test apps/api/test/external-upgrade.mjs` и
`node --test apps/api/test/client-external-integration.mjs`.
Первый тест поднимает собственный PostgreSQL и сравнивает заполненное состояние
до и после 23 → 24. Второй использует свежий deploy 24 миграций, API, Redis
и тестовое хранилище из CI. Проверки Chrome входят в scripts/media-e2e.mjs --bootstrap.
Для повторения создаётся чистая тестовая БД. Обратная миграция и работа с реальными
данными в этот срез не входят.

Socket.IO не принимает CUSTOMER в preview. В комнатах нет повторной проверки
членства перед рассылкой, поэтому внешний доступ ограничен HTTP через BFF.

## Web Push в NestJS preview

Транзакция нового сообщения создаёт PushIntent. Отдельный планировщик
раскрывает его в PushDelivery по устройствам через атомарный курсор PostgreSQL.
Redis Stream и общий outbox не служат очередью Push, их контракт сохранён.
Сбой провайдера не откатывает сообщение. Транспорт принимает только зашифрованное
тело. Подробнее о [доставке, аренде и сроках хранения](notifications.md).

## TASK-012. Realtime в NestJS preview

WebSocket доставляет авторизованные события в namespace /chat. Клиент сверяет
данные через HTTP. Доверенные серверные клиенты без Origin могут использовать
прежний JWT-путь. На каждом узле шлюз проверяет локальные сокеты перед выдачей
события. Отдельная история событий не хранится. См. [realtime.md](realtime.md).

### TASK-014 · Проверка медиа в preview

В тестовой конфигурации приватный MinIO хранит объект до проверки.
PostgreSQL хранит состояние, сроки и аренду непосредственно в MediaObject.
Обработчик NestJS передаёт байты в отдельный clamd по INSTREAM, проверяет
версию базы, фиксирует вердикт с аудитом и передаёт отклонённые объекты в
MediaCleanup. Браузер получает только безопасный статус через BFF.
[Топология и ограничения](media-model.md). Корневой Compose не изменён.
