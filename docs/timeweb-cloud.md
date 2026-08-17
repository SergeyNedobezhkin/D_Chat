# DChat в Timeweb Cloud и на обычном VPS

Этот профиль разворачивает готовый DChat на одной
Linux VM: Caddy с автоматическим TLS, web/PWA, enterprise API, PostgreSQL,
Redis, Coturn и MinIO. Он подходит для пилота, закрытого стенда и продуктовой
демонстрации. Для high availability web/edge следует оставить в Sites с
управляемыми D1/R2, а API, PostgreSQL, Redis и S3 масштабировать отдельно.

> App Platform пересоздаёт контейнер при каждом деплое. Не храните рабочую
> D1/R2-базу в `/data`: она подходит только для локального Docker. Для App
> Platform настройте удалённые libSQL и S3, как описано ниже.

## App Platform: постоянные данные

В переменных приложения задайте:

```dotenv
DCHAT_LIBSQL_URL=libsql://...
DCHAT_LIBSQL_AUTH_TOKEN=...
DCHAT_S3_ENDPOINT=https://s3.example.net
DCHAT_S3_BUCKET=dchat-production
DCHAT_S3_REGION=ru-1
DCHAT_S3_ACCESS_KEY_ID=...
DCHAT_S3_SECRET_ACCESS_KEY=...
DCHAT_REQUIRE_DURABLE_STORAGE=enabled
```

libSQL сохраняет аккаунты, чаты, роли и аудит. Закрытый S3 bucket сохраняет
аватары, файлы, голосовые и видеосообщения; объекты выдаются пользователю
только через API DChat с проверкой доступа. Флаг
`DCHAT_REQUIRE_DURABLE_STORAGE=enabled` специально останавливает деплой при
неполной конфигурации, чтобы приложение не вернулось к одноразовому диску.

Сначала создайте backup прежней базы. После переключения на новую пустую
libSQL базу владелец создаётся один раз через bootstrap-переменные; затем их
нужно удалить. Проверьте перезапуск приложения тестовой учётной записью и
файлом до подключения реальных пользователей.

## 1. Сервер и DNS

Создайте Ubuntu 24.04 VM с NVMe-диском. Для пилота разумный минимум —
4 vCPU, 8 GB RAM и 80 GB диска. Добавьте DNS `A`/`AAAA` запись домена,
указывающую на VM, и разрешите входящий трафик только на:

- `22/tcp` — SSH, предпочтительно по ключу и с IP allowlist;
- `80/tcp` — выпуск сертификата и redirect;
- `443/tcp` и `443/udp` — HTTPS/HTTP3.

Порты PostgreSQL, Redis, MinIO, web и API в базовом Compose привязаны к
`127.0.0.1` и не публикуются в интернет.

Официальная документация Timeweb Cloud:

- https://timeweb.cloud/docs/cloud-servers/manage-servers/create-server
- https://timeweb.cloud/docs/load-balancer/create-balancer

## 2. Конфигурация

Установите Docker Engine и Compose v2, загрузите репозиторий на сервер и
создайте production env:

```bash
cp .env.cloud.example .env
chmod 600 .env
```

Сгенерируйте независимые секреты и готовые TURN-учётные данные:

```bash
npm run env:release -- --domain chat.example.com --turn-external-ip 203.0.113.10 --output .env
chmod 600 .env
```

Замените домен, внешний IP, ACME email и OAuth-параметры. Обязательно
оставьте:

```dotenv
DCHAT_SECURE_COOKIES=true
DCHAT_TRUST_PROXY_HEADERS=enabled
DCHAT_TRUST_SITES_IDENTITY=disabled
DCHAT_DEMO_BOOTSTRAP=disabled
DCHAT_REGISTRATION_TENANT_ID=tenant-dchat-primary
DCHAT_REGISTRATION_APPROVAL=automatic
DCHAT_BOOTSTRAP_TENANT_NAME=DChat
DCHAT_BOOTSTRAP_OWNER_EMAIL=owner@chat.example.com
DCHAT_BOOTSTRAP_OWNER_PASSWORD=<одноразовый стойкий пароль>
```

`DCHAT_TRUST_PROXY_HEADERS=enabled` безопасен здесь, потому что приложение
доступно снаружи только через Caddy, который формирует forwarding headers.
Не публикуйте порт web напрямую на `0.0.0.0`.

При первом запуске зарегистрируйте локальный аккаунт с bootstrap email и
паролем из env. Он станет владельцем только если база ещё пуста. После входа
удалите `DCHAT_BOOTSTRAP_OWNER_EMAIL` и `DCHAT_BOOTSTRAP_OWNER_PASSWORD` из
переменных сервиса и перезапустите контейнеры. При значении
`DCHAT_REGISTRATION_APPROVAL=automatic` последующие Google- и
GitHub-регистрации с подтверждённым email получают доступ сразу. Локальная
регистрация email+пароль не подтверждает владение почтой и всегда остаётся
`invited` до активации владельцем или администратором. Для закрытого
корпоративного пространства можно отправлять на ручную проверку также OAuth,
задав `required`.

## 3. Google OAuth

В Google Cloud создайте OAuth client типа **Web application**. Укажите:

```text
Authorized JavaScript origin:
https://chat.example.com

Authorized redirect URI:
https://chat.example.com/api/auth/oauth/google/callback
```

Redirect URI должен совпасть полностью, включая `https`, регистр, путь и
отсутствие завершающего `/`. В `.env` задайте:

```dotenv
DCHAT_GOOGLE_CLIENT_ID=...
DCHAT_GOOGLE_CLIENT_SECRET=...
```

DChat запрашивает только `openid email profile`, проверяет подтверждённую
почту, state, browser-bound HttpOnly cookie и PKCE. Provider token после
идентификации пользователя не сохраняется.

Официальная настройка Google:
https://developers.google.com/identity/protocols/oauth2/web-server

Для GitHub зарегистрируйте OAuth App с callback:

```text
https://chat.example.com/api/auth/oauth/github/callback
```

и задайте:

```dotenv
DCHAT_GITHUB_CLIENT_ID=...
DCHAT_GITHUB_CLIENT_SECRET=...
```

GitHub-вход использует PKCE, принимает только подтверждённый email и не
сохраняет provider access token.

Первый вход нового клиента через Google или GitHub при `automatic` создаёт
активный аккаунт и сессию. При `required` OAuth сохраняет заявку в очереди.
Локальная форма всегда создаёт pending-заявку до активации в админ-панели,
кроме одноразового bootstrap владельца в пустой базе.

## 4. WebRTC и TURN

Аудио- и видеозвонки работают как 1:1 WebRTC-сессии. Signaling проходит
через авторизованный web API DChat, а медиа по возможности передаётся
напрямую между участниками. Compose уже включает Coturn. Для него откройте
`3478/tcp`, `3478/udp` и `49160-49200/udp`, задайте публичный IP или
public/private NAT mapping в `DCHAT_TURN_EXTERNAL_IP`.

```dotenv
DCHAT_TURN_URLS=turn:chat.example.com:3478?transport=udp,turn:chat.example.com:3478?transport=tcp
DCHAT_TURN_USERNAME=...
DCHAT_TURN_CREDENTIAL=...
DCHAT_TURN_EXTERNAL_IP=203.0.113.10
```

Для строгих корпоративных сетей подключите управляемый `turns:` endpoint
на 443 с краткоживущими credentials.

## 5. Запуск

Сначала проверьте итоговую конфигурацию, затем соберите и запустите:

```bash
docker compose -f docker-compose.yml -f docker-compose.cloud.yml config
docker compose -f docker-compose.yml -f docker-compose.cloud.yml build --pull
docker compose -f docker-compose.yml -f docker-compose.cloud.yml up -d
docker compose -f docker-compose.yml -f docker-compose.cloud.yml ps
```

После прохождения healthchecks откройте `https://chat.example.com`.
Enterprise API доступен через `/api/v1`, его realtime Socket.IO transport —
через `/socket.io`. Signaling 1:1-звонков текущего web-контура использует
авторизованные HTTP endpoints D1, а не публичный WebSocket. Caddy
автоматически получает и обновляет TLS-сертификат.

Web-контейнер также запускает minute scheduler для очистки истёкших звонков и
повторной доставки очереди push-уведомлений. Он обращается только через loopback
к HMAC-защищённому hook `/__dchat_internal_scheduled`; Caddy блокирует этот путь
снаружи ответом `404`. Не удаляйте scheduler-wrapper и этот запрет при адаптации
Dockerfile или ingress.

Для обновления:

```bash
git pull --ff-only
docker compose -f docker-compose.yml -f docker-compose.cloud.yml build --pull
docker compose -f docker-compose.yml -f docker-compose.cloud.yml up -d
```

Миграции PostgreSQL выполняет отдельный `api-migrate` job до запуска API.
D1/R2-совместимое состояние web хранится в volume `dchat-web-state`.

## 6. Резервное копирование и эксплуатация

До подключения реальных пользователей настройте ежедневные snapshots VM и
отдельные backups:

- `pg_dump` для PostgreSQL;
- архив read-only snapshot volume `dchat-web-state`;
- резервирование Redis AOF;
- S3 versioning/replication либо `mc mirror` для MinIO;
- off-site хранение с проверкой восстановления.

Никогда не используйте `docker compose down -v` на рабочем стенде: команда
удаляет все постоянные данные.

Для эксплуатации также нужны централизованные логи, uptime checks, алерты по
диску/памяти, ротация OAuth/JWT/auth secrets и регулярное обновление base
images.

## 7. Масштабирование

Single-node cloud profile нельзя масштабировать несколькими web-репликами:
локальный Workerd state рассчитан на одну реплику. Два рекомендуемых пути:

1. web/edge API — Sites + D1 + R2, enterprise API — Timeweb Cloud;
2. миграция всех web API на enterprise API/PostgreSQL/S3, после чего API можно
   масштабировать через Redis Socket.IO adapter и Timeweb Load Balancer.

Для групповых звонков и высокой конкурентности дополнительно нужны
горизонтальный signaling через Redis, управляемый TURN и отдельный SFU
(например, LiveKit/mediasoup). Текущий P2P-контур намеренно ограничен
двумя участниками.

Timeweb Load Balancer умеет завершать TLS и объединять несколько backend VM.
При его использовании оставьте secure cookies, передавайте только
перезаписанные proxy headers и ограничьте вход к backend security group
адресами балансировщика.
