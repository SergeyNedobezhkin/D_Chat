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
- Безопасный service worker: HTML переписки, API и auth-маршруты не кэшируются.
- D1/Drizzle: пользователи, чаты, участники, сообщения, receipts, audit и CRM
  outbox.
- Tenant/membership/RBAC проверки на сервере.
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

Для изолированной локальной демонстрации edge API можно временно задать
`DCHAT_DEMO_BOOTSTRAP=enabled`. Флаг создаёт ограниченный набор D1-данных при
первом аутентифицированном входе и не должен включаться в публичной или общей
среде. В production также задайте `DCHAT_DEMO_OWNER_EMAIL`: только этот
аутентифицированный пользователь сможет создать или восстановить demo-owner.
Значение по умолчанию в `.env.example` — `disabled`.

## Локальная инфраструктура enterprise API

Создайте локальные env-файлы, не добавляя их в Git:

```powershell
Copy-Item .env.example .env
Copy-Item apps/api/.env.example apps/api/.env
docker compose up -d postgres redis minio
npm run contracts:build
npm run api:prisma:generate
npm run api:prisma:migrate
npm run api:dev
```

API использует `http://localhost:3001/api/v1`, Socket.IO namespace `/chat`.
MinIO зарезервирован под следующий срез вложений; текущий API не принимает
файлы, пока не добавлены malware scanning и signed URLs.

Значения в `.env.example` предназначены только для loopback-разработки.
Production secrets должны храниться в Vault/KMS и ротироваться.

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
