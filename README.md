# D_Chat

D_Chat — защищённый корпоративный PWA-мессенджер для внутренней коммуникации
и изолированной работы с заказчиками. Текущий репозиторий содержит работающий
web-срез, edge API для демонстрации и каркас enterprise backend.

## Что уже реализовано

- Telegram-like responsive UI для desktop и mobile.
- Разделение внутреннего и клиентского контуров.
- CRM-контекст сделки рядом с перепиской.
- Поиск, фильтры, реакции, статусы доставки и интерактивный composer.
- Installable PWA, offline fallback и Web Push handlers.
- Backend-настройка Web Push, VAPID и privacy defaults описана в
  [`docs/notifications.md`](docs/notifications.md).
- Безопасный service worker: HTML переписки, API и auth-маршруты не кэшируются.
- D1/Drizzle: пользователи, чаты, участники, сообщения, receipts, audit и CRM
  outbox.
- Tenant/membership/RBAC проверки на сервере.
- App-owned auth для self-hosted режима: local register/login, непрозрачные
  серверные сессии и OAuth 2.0 + PKCE через GitHub/Google.
- NestJS/Fastify enterprise API с PostgreSQL/Prisma, Redis, Socket.IO,
  access JWT и ротацией opaque refresh tokens.
- Версионированные контракты событий в `@d-chat/contracts`.

## Структура

```text
app/                    Web/PWA и edge API для рабочего MVP
db/                     D1 Drizzle schema
drizzle/                Версионированные D1 migrations
worker/                 Cloudflare-compatible entrypoint и security headers
apps/api/               Enterprise NestJS/Fastify API
packages/contracts/     Общие HTTP/realtime/event контракты
docs/                   Архитектурные решения и границы безопасности
public/                 PWA assets, service worker, offline и social preview
```

Два server runtime не являются двумя production-бэкендами. Edge API делает
демо самостоятельно разворачиваемым, а `apps/api` — целевая основа для
корпоративной инфраструктуры. Правило перехода описано в
`docs/architecture.md`.

## Быстрый запуск web/PWA

Требуется Node.js `>=22.13.0`.

```powershell
npm install
npm run dev
```

Локальный интерфейс откроется на `http://localhost:3000`.

Для локальной регистрации и входа задайте `DCHAT_AUTH_SECRET` длиной не менее
32 случайных байт. D_Chat хранит пароль как PBKDF2-SHA-256 hash, а session
cookie — только в виде SHA-256 digest в D1. На loopback HTTP допустим
`DCHAT_SECURE_COOKIES=false`; на любом общем стенде включите HTTPS и значение
`true`. Полная настройка провайдеров и redirect URI описана в
[`docs/authentication.md`](docs/authentication.md).

Для изолированной локальной демонстрации edge API можно временно задать
`DCHAT_DEMO_BOOTSTRAP=enabled`. Флаг создаёт ограниченный набор D1-данных при
первом аутентифицированном входе и не должен включаться в публичной или общей
среде. В production также задайте `DCHAT_DEMO_OWNER_EMAIL`: только этот
аутентифицированный пользователь сможет создать или восстановить demo-owner.
Значение по умолчанию в `.env.example` — `disabled`.

## Один контейнер Docker

Текущий мессенджер и админка запускаются без отдельного enterprise backend:

```powershell
# При первом запуске, только если .env отсутствует:
node scripts/generate-release-env.mjs --output .env
npm run docker:up
# Локальный владелец для входа, даже если почта ещё не подключена:
npm run docker:owner
```

Открыть `http://localhost:3210`. Контейнер `d-chat-web-1`, образ `dchat:local`.
Данные сохраняются в named volume между перезапусками. `npm run docker:down`
останавливает контейнер без удаления данных. Подробнее — [`docs/docker.md`](docs/docker.md).
Данные для входа локального владельца: `outputs/local-access.txt` (не публиковать).

## Полный запуск в Docker

Полный локальный контур поднимает web/PWA, enterprise API, PostgreSQL, Redis
и MinIO. Все host-порты по умолчанию доступны только через `127.0.0.1`.

```powershell
Copy-Item .env.docker.example .env
# Замените все локальные credentials в .env
docker compose build
docker compose up -d
docker compose ps
```

PWA откроется на `http://localhost:3000`, API readiness — на
`http://localhost:3001/api/v1/health/ready`, MinIO console — на
`http://localhost:9001`.

Compose автоматически применяет reviewable Prisma migrations отдельным job
до запуска API, создаёт приватный MinIO bucket и сохраняет PostgreSQL, Redis,
MinIO и локальный D1 в named volumes.

Архитектурные ограничения локального Workerd/D1, правила масштабирования API,
production security baseline и команды эксплуатации описаны в
[`docs/docker.md`](docs/docker.md).

Для закрытого облачного пилота добавлен TLS-профиль с Caddy:

```powershell
Copy-Item .env.cloud.example .env
# Заполните домен и все secrets
docker compose -f docker-compose.yml -f docker-compose.cloud.yml up -d --build
```

Пошаговая настройка Timeweb Cloud/VPS, Google OAuth, DNS, backups и границы
single-node масштабирования описаны в
[`docs/timeweb-cloud.md`](docs/timeweb-cloud.md).

Если нужен только прежний infrastructure-only режим для запуска API с host
Node.js, используйте `docker compose up -d postgres redis minio`, затем команды
из `apps/api/README.md`.

## Проверки

```powershell
npm run typecheck:web
npm run contracts:typecheck
npm run api:prisma:validate
npm run api:typecheck
npm run lint
npm test
```

Для `api:prisma:validate` должен быть задан `DATABASE_URL`; подключение к базе
для самой проверки схемы не требуется.

## Security notes

- Доступ к чатам определяется на сервере по `tenantId + membership`; клиентский
  UI не является границей авторизации.
- Access JWT короткоживущий. Refresh token хранится в БД только как SHA-256
  digest, ротируется после каждого применения, а повторное использование
  отзывает всю token family.
- В web/edge-контуре Sites identity имеет приоритет. В self-hosted режиме
  используются HttpOnly + SameSite=Lax app sessions; заголовки Sites не
  доверяются без явного `DCHAT_TRUST_SITES_IDENTITY=enabled`.
- Confidential/restricted сообщения по умолчанию попадают в CRM outbox без
  текста. Передача содержимого требует явной политики интеграции.
- PWA не может гарантированно запретить скриншоты. D_Chat использует
  персонализированный watermark как deterrence, а реальную защиту обеспечивают
  RBAC, минимизация выдачи, аудит и отзыв доступа.
- Service worker сохраняет только фиксированные public assets и `_next/static`;
  переписка и authenticated responses всегда идут через сеть.

## Следующий production-срез

1. Корпоративный OIDC/SSO вместо локального password login.
2. PostgreSQL RLS как дополнительная tenant-защита.
3. R2/S3/MinIO pipeline: quarantine, AV scan, encryption и signed downloads.
4. Webhook delivery ledger поверх уже подключённых Redis Streams/PubSub.
5. OpenTelemetry, централизованные edge rate limits и SLO-алерты.
6. CRM provider adapters с per-chat content policy.
