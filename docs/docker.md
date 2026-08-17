# Docker-развёртывание DChat

`docker-compose.yml` поднимает web/PWA, API, PostgreSQL, Redis, Coturn и
MinIO. Все опубликованные порты по
умолчанию привязаны только к `127.0.0.1`.

## Топология

```text
127.0.0.1:3000 -> web (production bundle + local Workerd/D1)
127.0.0.1:3001 -> NestJS/Fastify API
                         |-> PostgreSQL
                         |-> Redis / Socket.IO / outbox stream
127.0.0.1:3478 -> Coturn (WebRTC relay, TCP/UDP)
127.0.0.1:9000 -> MinIO S3 API
127.0.0.1:9001 -> MinIO console
```

`backend` — внутренняя Docker-сеть без прямого выхода наружу. API и MinIO
также подключены к `edge`, а PostgreSQL и Redis доступны приложению только
через `backend`. Host-порты баз данных оставлены для локальной диагностики,
но слушают исключительно loopback.

## Первый запуск

Требуются Docker Engine и Docker Compose v2.

Сгенерируйте локальный `.env` с независимыми секретами, VAPID-ключами и
TURN-учётными данными. Скрипт не печатает значения секретов в консоль:

```powershell
npm run env:release -- --output .env
docker compose build
docker compose up -d
docker compose ps
```

`DCHAT_REGISTRATION_TENANT_ID` определяет пространство, куда поступают заявки
самостоятельной регистрации и первого OAuth-входа. В инсталляции с ровно одним
активным пространством его можно оставить пустым; при нескольких пространствах
ID обязателен. `DCHAT_REGISTRATION_APPROVAL=automatic` сразу допускает только
новые OAuth-идентичности с подтверждённым email. Значение `required` отправляет
и их на ручную проверку. Локальная регистрация email+пароль не доказывает
владение почтой, поэтому всегда остаётся `invited` до активации владельцем или
администратором и не получает серверную сессию.

Для полностью свежей базы задайте `DCHAT_BOOTSTRAP_OWNER_EMAIL` и
`DCHAT_BOOTSTRAP_OWNER_PASSWORD`. Только совпавшая с ними первая локальная
регистрация создаст активного внутреннего владельца. Как только пространство
создано, этот путь закрывается навсегда; удалите обе переменные из окружения.

После прохождения healthcheck доступны:

- PWA: `http://localhost:3000`;
- enterprise API readiness:
  `http://localhost:3001/api/v1/health/ready`;
- MinIO console: `http://localhost:9001`.

`minio-init` однократно и идемпотентно создаёт приватный bucket
`dchat-attachments`. Он относится к enterprise API и подготовлен для
будущего quarantine/AV-scan/signed-URL pipeline. Демонстрационный web-контур
уже загружает медиа через собственный авторизованный API и локальное
R2-совместимое хранилище Workerd; это отдельный storage path.
Перед ним `minio-volume-init` один раз нормализует владельца named volume,
имея только capability `CHOWN`; сам сервер MinIO постоянно работает под
UID/GID `1000:1000`.

Self-hosted авторизация работает через D1-сессии. GitHub/Google становятся
доступны только если в `.env` заданы обе переменные соответствующего
провайдера. OAuth secrets передаются контейнеру только во время запуска,
записываются entrypoint в `0600`-файл на `/tmp` tmpfs и загружаются Workerd
через `--env-file`; в image layers и аргументы процесса они не попадают.
Docker environment всё равно виден привилегированному оператору Docker,
поэтому shared/production среда должна получать значения из secret manager.

Звонки — 1:1 WebRTC-сессии с авторизованным signaling через web API.
Compose уже включает Coturn и использует `DCHAT_TURN_URLS`,
`DCHAT_TURN_USERNAME` и `DCHAT_TURN_CREDENTIAL`.
TURN-credentials возвращаются только вошедшим участникам конкретного звонка.
Для публичного production задайте внешний IP в
`DCHAT_TURN_EXTERNAL_IP`, откройте TCP/UDP 3478 и UDP 49160–49200. Для
крупного развёртывания предпочтительны краткоживущие credentials и
управляемый `turns:` на 443.

Полезные команды:

```powershell
docker compose logs -f web api
docker compose restart web api
docker compose down
```

`docker compose down -v` удаляет PostgreSQL, Redis, MinIO и локальный D1
без возможности восстановления. Используйте эту команду только для
осознанного полного сброса демонстрационных данных.

## Миграции

Перед каждым стартом API Compose запускает одноразовый `api-migrate`.
Он ждёт healthy PostgreSQL и выполняет только:

```text
prisma migrate deploy
```

API стартует после успешного завершения миграции и healthy Redis. Если
миграция завершилась ошибкой, API не запускается. Начальная версия схемы
хранится в `apps/api/prisma/migrations`.

Новые миграции создаются разработчиком через `prisma migrate dev`, проходят
review и попадают в образ. `prisma db push` в контейнерном startup не
используется: он не даёт контролируемой истории production-схемы.

## Почему web работает через Workerd

`vinext start` корректно обслуживает SSR и static assets в Node.js, но его
Node production server вызывает Worker handler без Cloudflare environment
bindings. Поэтому встроенные D1 API-маршруты D_Chat в таком режиме не имеют
binding `DB`.

Docker web image сначала выполняет production `vinext build`, затем запускает
готовый bundle в локальном Workerd через Wrangler. D1 сохраняется в named
volume `dchat-web-state`. Этот runtime предназначен для закрытой локальной
демонстрации, а не для публикации в интернет.

В Cloudflare cron из `vite.config.ts` запускает Worker автоматически. Локальный
`wrangler dev` этого не делает, поэтому Docker entrypoint включает внутренний
scheduled hook, а отдельный runtime-wrapper вызывает его раз в минуту и
корректно передаёт Wrangler сигналы остановки. Hook
`/__dchat_internal_scheduled` принимает только HMAC, производный от
`DCHAT_AUTH_SECRET`, и предназначен для loopback-вызова: cloud-профиль Caddy
всегда отвечает на него `404`, а host-порт web остаётся привязанным к
`127.0.0.1`.

Для production есть два корректных пути:

1. размещать web/edge API в Cloudflare Workers/Sites с управляемым D1;
2. перевести web на enterprise API/PostgreSQL и оставить Node container за
   TLS ingress.

Не публикуйте Wrangler dev runtime наружу и не масштабируйте несколько web
реплик поверх одного локального D1 volume.

## Масштабирование API

Enterprise API stateless: Socket.IO использует Redis adapter, tenant limits
хранятся в Redis, а outbox relay применяет claim locks. Поэтому API можно
масштабировать горизонтально за ingress.

WebRTC signaling web-приложения сейчас хранится в D1 и
подходит для 1:1 пилота. Для массового production-контура вынесите signaling
в stateless API/Redis, добавьте управляемый TURN и SFU для групповых звонков.

Текущий Compose публикует один API-контейнер на `127.0.0.1:3001` для
демонстрации. Для нескольких реплик в целевой среде:

- уберите прямой host-port API;
- разместите TLS reverse proxy/load balancer в `edge`;
- используйте WebSocket-only режим (по умолчанию) либо sticky sessions при
  включённом Socket.IO polling;
- вынесите PostgreSQL, Redis и S3 в управляемые HA-сервисы;
- запускайте миграцию как отдельный release job до rollout API;
- задайте CPU/memory limits, autoscaling и PodDisruptionBudget на уровне
  оркестратора.

Одиночные PostgreSQL, Redis и MinIO в этом Compose дают постоянные volumes,
но не high availability и не disaster recovery.

## Security baseline

- Web и API работают непривилегированным пользователем, с read-only root
  filesystem, `no-new-privileges` и без Linux capabilities.
- Runtime writable paths ограничены `tmpfs` и именованными volumes.
- PostgreSQL, Redis и MinIO имеют healthchecks и graceful stop periods.
- Redis использует пароль и AOF; production требует private networking,
  ACL/TLS и отдельные credentials.
- `.env.docker.example` содержит только локальные демонстрационные значения.
  Production secrets должны поступать из Vault/KMS/Docker secrets и
  ротироваться.
- Публикация портов на `0.0.0.0` намеренно отсутствует. Внешний доступ должен
  идти только через TLS ingress с allowlist/rate limits.

Зафиксированный официальный образ MinIO
`RELEASE.2025-09-07T16-13-09Z` пригоден только для локального demo. Следующий
upstream security release `RELEASE.2025-10-15T17-29-55Z` исправляет
privilege-escalation CVE, но официальный готовый container для него не
публиковался. Для shared/production среды обязательно задайте
`MINIO_IMAGE` на проверенный внутренний образ, собранный из исправленного
upstream tag, либо используйте управляемое S3/R2.
