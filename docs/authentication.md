# D_Chat authentication

Web/PWA поддерживает два способа идентификации:

1. На Sites доверенная SIWC-идентификация из edge headers имеет приоритет.
2. В self-hosted/Docker режиме приложение использует собственные аккаунты и
   непрозрачные серверные сессии.

Клиентские JWT для edge API не принимаются. `requireViewer()` сначала
проверяет доверенную Sites identity, затем app session и после этого применяет
обычные tenant/status/RBAC проверки.

## Обязательные переменные

```dotenv
DCHAT_AUTH_SECRET=<не менее 32 случайных байт>
DCHAT_PUBLIC_ORIGIN=https://chat.example.com
DCHAT_REGISTRATION_TENANT_ID=tenant-dchat-primary
DCHAT_REGISTRATION_APPROVAL=automatic
DCHAT_BOOTSTRAP_TENANT_NAME=DChat
DCHAT_BOOTSTRAP_OWNER_EMAIL=owner@chat.example.com
DCHAT_BOOTSTRAP_OWNER_PASSWORD=<одноразовый стойкий пароль>
DCHAT_SECURE_COOKIES=true
DCHAT_TRUST_PROXY_HEADERS=enabled
DCHAT_TRUST_SITES_IDENTITY=disabled
```

`DCHAT_AUTH_SECRET` используется для HMAC privacy/rate-limit fingerprints и
AES-GCM защиты временного PKCE verifier. Он не должен попадать в Git, image
layers или frontend bundle. В production храните его в secret manager.

`DCHAT_PUBLIC_ORIGIN` должен быть origin без path. Production принимает только
HTTPS. HTTP разрешён для `localhost`/`127.0.0.1`. Если TLS завершается на
reverse proxy, он должен перезаписывать `X-Forwarded-For` и
`X-Forwarded-Proto`; только после этого включайте
`DCHAT_TRUST_PROXY_HEADERS=enabled`.

`DCHAT_REGISTRATION_TENANT_ID` указывает рабочее пространство, которое
принимает самостоятельные регистрации и первый вход через Google или GitHub.
`DCHAT_REGISTRATION_APPROVAL` управляет только идентичностями, для которых
владение email уже доказано OAuth-провайдером: при `automatic` они получают
доступ сразу, при `required` остаются в очереди до решения владельца или
администратора. Локальная форма email+пароль создаёт пользователя со статусом
`invited` и отправляет одноразовый код на email. Правильный код активирует
аккаунт без решения администратора; до подтверждения сессия не выдаётся.
Повторный локальный вход запускает подтверждение, но сам аккаунт не активирует. Без tenant key
регистрация разрешена только при наличии ровно одного активного пространства с
активным владельцем или администратором. Trusted Sites identity не проходит
локальный approval-flow: заранее provisioned запись `invited` активируется при
первом доверенном запросе (уже активная используется как есть). Если на её email
существовал неподтверждённый local password, он удаляется до выдачи доступа.

В пустой self-hosted базе ещё нет администратора. Для неё оператор один раз
задаёт `DCHAT_BOOTSTRAP_OWNER_EMAIL` и `DCHAT_BOOTSTRAP_OWNER_PASSWORD`:
совпавшая первая локальная регистрация создаёт активного внутреннего владельца.
Путь автоматически закрывается после появления первого пространства; затем
bootstrap-переменные необходимо удалить.

## Письма подтверждения

Подключён адаптер [Resend Email API](https://resend.com/docs/api-reference/emails/send-email).
Оператор отдельно создаёт сервис, подтверждает домен отправителя и задаёт secrets:

```dotenv
DCHAT_MAIL_PROVIDER=resend
DCHAT_MAIL_API_KEY=<секретный API key>
DCHAT_MAIL_FROM=DChat <noreply@your-verified-domain.example>
```

Это не означает, что сервис уже настроен: без этих значений регистрация
недоступна (`503 EMAIL_NOT_CONFIGURED`), существующие подтверждённые аккаунты
продолжают входить. Доставка на реальный адрес должна быть проверена до релиза.
Код содержит восемь цифр, живёт 15 минут и допускает не более пяти попыток.
Повторная отправка разрешена через 60 секунд и отзывает предыдущий код.
В базе сохраняются только хеш challenge и keyed fingerprint кода; сырые коды
не попадают в API-ответы или логи. Подтверждение связано с конкретной версией
парольной учётной записи. Отключённый пользователь или tenant не активируется.

На self-hosted окружениях оставляйте `DCHAT_TRUST_SITES_IDENTITY=disabled`,
иначе пользователь сможет подделать identity headers при ошибочной настройке
proxy. В Sites deployment задайте `enabled`: hostname не считается
доказательством доверия, флаг нужен и для стандартного, и для custom domain.

## HTTP API

### Local account

- `POST /api/auth/register`

  ```json
  {
    "email": "owner@example.com",
    "displayName": "D_Chat Owner",
    "password": "a long private passphrase",
    "clientNonce": "signup-5f24740c-2853-4e3e"
  }
  ```

  `clientNonce` обеспечивает идемпотентность. Повтор с тем же nonce и другим
  payload отклоняется. Новый пользователь создаётся со статусом `invited`,
  получает HTTP 202 с `verification` (challenge, email, expiresAt,
  resendAfterSeconds), но без сессии. Для её получения нужен код из письма.
  Единственное исключение —
  совпавший одноразовый owner bootstrap в полностью пустой базе: он получает
  HTTP 201 и сессию сразу.

- `POST /api/auth/login`

  ```json
  {
    "email": "owner@example.com",
    "password": "a long private passphrase"
  }
  ```

- `POST /api/auth/verify-email` — принимает `{ "challenge": "…", "code": "12345678" }`,
  атомарно активирует аккаунт, однократно погашает код и выдаёт сессию.
- `POST /api/auth/logout` — отзывает digest сессии в D1 и очищает cookie.
- `GET /api/auth/me` — возвращает текущего viewer, метод входа и доступность
  провайдеров.
- `GET /api/auth/providers` — публично сообщает, какие кнопки входа можно
  показывать. Provider с отсутствующими secrets возвращается как `false`.

Все POST routes требуют same-origin browser request. Пароль — 12–128
символов. PBKDF2-SHA-256 использует уникальную 128-bit salt и 600 000
итераций. Cookie `dchat_session` имеет `HttpOnly`, `SameSite=Lax`, `Path=/`,
семидневный TTL и `Secure` в HTTPS/production. В D1 хранится только SHA-256
digest токена. При новом входе текущая сессия ротируется; на пользователя
оставляется не более десяти активных сессий.

Login/register защищены атомарными D1 rate-limit buckets одновременно по
адресу и нормализованному account discriminator. Значения bucket,
client nonce, IP и user-agent хранятся только как keyed fingerprints.

## GitHub OAuth

Зарегистрируйте OAuth App с callback:

```text
https://chat.example.com/api/auth/oauth/github/callback
```

```dotenv
DCHAT_GITHUB_CLIENT_ID=...
DCHAT_GITHUB_CLIENT_SECRET=...
```

Начало входа:

```text
GET /api/auth/oauth/github/start?returnTo=/
```

Запрашиваются только `read:user user:email`. D_Chat принимает только
подтверждённый GitHub email.

## Google OAuth

Создайте OAuth 2.0 Web application и добавьте exact redirect URI:

```text
https://chat.example.com/api/auth/oauth/google/callback
```

```dotenv
DCHAT_GOOGLE_CLIENT_ID=...
DCHAT_GOOGLE_CLIENT_SECRET=...
```

Начало входа:

```text
GET /api/auth/oauth/google/start?returnTo=/
```

Scopes ограничены `openid email profile`; аккаунт принимается только при
`email_verified=true`.

## OAuth security properties

- `state` — одноразовый 256-bit random value, в D1 хранится его SHA-256.
  Provider-scoped HttpOnly + SameSite=Lax cookie на десять минут привязывает
  тот же state к браузеру, начавшему вход; callback строго сравнивает и всегда
  очищает cookie. Переданная другому браузеру callback-ссылка вход не выполнит.
- Оба провайдера используют PKCE S256.
- PKCE verifier шифруется AES-GCM с привязкой к provider и state digest,
  живёт не более десяти минут и помечается использованным до token exchange.
- Callback URI строится только из `DCHAT_PUBLIC_ORIGIN`; callback с другого
  origin отклоняется.
- `returnTo` принимает только локальный path, поэтому open redirect
  невозможен.
- Provider access token используется только в памяти для загрузки профиля.
  Access/refresh tokens не пишутся в D1, cookie, URL или browser storage.
- После callback выполняется `303` redirect на чистый локальный URL, поэтому
  authorization code не остаётся на странице приложения.

Если provider credentials не заданы, start endpoint возвращает
`503 OAUTH_PROVIDER_NOT_CONFIGURED`; фиктивного успешного входа нет.

После первого успешного OAuth-входа DChat создаёт пользователя в настроенном
пространстве. При automatic policy сессия создаётся сразу; required policy
оставляет прежний review-flow со статусом `invited`. Если подтверждённый email
уже зарегистрирован, provider безопасно связывается с существующей учётной
записью. Повторный вход не перезаписывает имя, загруженный аватар и персональные
настройки пользователя; disabled-аккаунты и suspended tenant по-прежнему
блокируются.

Если этот email ранее использовали для pending local-регистрации без
подтверждения почты, успешный OAuth становится доказательством владения email.
Связывание и возможная активация выполняются одной транзакцией, а прежний
неподтверждённый local password credential удаляется. Это не позволяет заранее
зарегистрировать чужой email и сохранить доступ после входа настоящего владельца
через OAuth.

## TASK-002 · Google для NestJS preview

Эта секция относится только к DCHAT_UI_BACKEND=nestjs. Выше описан Edge.
У Google зарегистрируйте отдельный точный redirect URI вида
`https://preview.example.com/api/nest/auth/oauth/google/callback`.
На API задайте DCHAT_NEST_GOOGLE_CLIENT_ID, DCHAT_NEST_GOOGLE_CLIENT_SECRET,
DCHAT_NEST_GOOGLE_CALLBACK и APP_ORIGIN с origin страницы. Для локальной проверки
разрешён HTTP на localhost или 127.0.0.1. Внешние credentials на web не передаются.
BFF и NestJS должны использовать общий непустой DCHAT_AUTH_SECRET длиной не менее
32 байт. DCHAT_PUBLIC_ORIGIN задаёт публичный адрес BFF. Не пишите его секреты в логи.

Внутренний POST `/api/v1/auth/oauth/google/{availability,start,callback}`
требует HMAC тела и операции от BFF. Клиенту не передаётся подпись.
Проверка configuration при отсутствии полей возвращает недоступность Google.
Start использует DCHAT_NEST_ORGANIZATION_SLUG со стороны BFF и обычное разрешение
организации регистрации в NestJS. Без slug применяется DCHAT_REGISTRATION_TENANT_ID
либо единственная подходящая активная организация с активным OWNER или ADMIN.

Google получает только openid email profile. Authorization URL содержит обязательные
state, nonce и PKCE S256 challenge. Сервер хранит SHA-256 state, nonce и привязки
браузера, а verifier шифрует AES-GCM с контекстом flow. Срок 600 секунд.
Условное удаление погашает flow до обмена. При ошибке нужен новый вход.
Обмен, JWKS и UserInfo используют фиксированные HTTPS endpoints Google,
общий срок 8 секунд, JSON не более 64 КиБ, без перехода по перенаправлениям.
Проверяются RS256, kid, iss, aud, exp, nonce и совпадение sub с UserInfo.
Нужен подтверждённый email. Провайдерские токены не записываются в БД.

Миграция 20261215190000_google_preview добавляет OAuthFlow и AuthIdentity,
снимает NOT NULL с User.passwordHash. Отсутствие хеша запрещает локальный вход.
Внешний subject уникален для провайдера, пользователь принадлежит тому же tenant,
допускается одна привязка Google на пользователя. Существующая привязка имеет
приоритет. Первичная привязка допускает только единственный ACTIVE аккаунт
в нужной организации. При неоднозначности или чужой организации вход отклоняется.
Профиль, пароль, роли и организация при повторном входе не обновляются из Google.

DCHAT_REGISTRATION_APPROVAL=automatic создаёт ACTIVE пользователя.
При required создаётся INVITED пользователь с внешней identity без activatedAt,
без пароля и сессии. Даже после изменения политики такой пользователь ожидает
явной активации. Первый вход после перехода в ACTIVE отмечает активацию.
Очередь одобрения описана в TASK-005. Операции привязки, аудита
и выдачи сессии используют одну транзакцию. Аудит auth.oauth.google.* содержит
provider и requestId. Отказ с известным flow записывается для его tenant.
При отсутствии достоверного tenant запись к произвольной организации не привязывается.

Для изолированной проверки запустите API с `node --import ./apps/api/test/google-mock.mjs apps/api/dist/main.js`
только с одноразовыми переменными workflow, APP_ORIGIN=http://localhost:13300
и выделенными PostgreSQL/Redis. Тестовый процесс перехватывает три вызова Google
и использует локальную подписанную фикстуру на 127.0.0.1:3026. В обычном запуске
подмены нет. После `node --test apps/api/test/integration.mjs` выполните
`node --test apps/api/test/google-integration.mjs`. Для браузера нужна чистая
база и оба web по образцу CI, затем `DCHAT_E2E_EXPIRE=1 node scripts/media-e2e.mjs --bootstrap`.
Настоящий Google и публичная сеть этой проверкой не покрываются.

### Регрессия миграции Google и два прогона integration

Обновлено 16.12.2026 для TASK-002-FIX-01.

Из корня чистой копии с Node 22 и локальным Docker выполните:

```bash
npm ci --prefer-offline --no-audit --no-fund
npm run contracts:build
npm run api:prisma:generate
npm run api:build
node --test apps/api/test/google-upgrade.mjs
```

Тест создаёт собственный контейнер PostgreSQL 16 на случайном порту loopback.
Он передаёт Prisma URL этого контейнера независимо от внешнего DATABASE_URL.
Во временный каталог копируются миграции 1–19, затем №20. На каждом этапе
`prisma migrate deploy` сверяется с журналом БД. Между этапами тест заполняет
таблицы, после обновления сравнивает все поля и количества, проверяет уникальность
и внешние ключи AuthIdentity и OAuthFlow, затем вызывает AuthService.login для
старого пользователя и пользователя без пароля. По завершении тест удаляет
свой контейнер с томом и временный каталог. Откат production этим не проверяется.

В [workflow](../.github/workflows/ci.yml) матрица integration выполняет два
последовательных запуска. В первом отдельно запускается тест обновления.
В каждом запуске используются новые сервисы PostgreSQL и Redis. На чистой БД
сервиса выполняется `npm run prisma:migrate:deploy -w @d-chat/api`, затем
запускаются почтовая заглушка и API с Google fixture по инструкции выше.
В каждом окружении выполните по порядку:

```bash
node --test apps/api/test/integration.mjs
node --test apps/api/test/google-integration.mjs
```

Для каждого запуска сохраните оба итога TAP и проверьте логи API и тестов
на P2028. Для повтора создайте новые сервисы и процессы с теми же тестовыми
настройками. Наборы используют случайные UUID. Не используйте рабочий .env.

## TASK-003 · GitHub OAuth для NestJS preview

Обновлено 16.12.2026. По умолчанию остаётся Edge. При DCHAT_UI_BACKEND=nestjs
настройте на сервере API отдельное GitHub OAuth App. Задайте DCHAT_NEST_GITHUB_CLIENT_ID,
DCHAT_NEST_GITHUB_CLIENT_SECRET и DCHAT_NEST_GITHUB_CALLBACK. Не передавайте эти
учётные данные в браузер или web-контейнер. Callback должен полностью совпадать с
зарегистрированным URL `{DCHAT_PUBLIC_ORIGIN}/api/nest/auth/oauth/github/callback`.
Origin должен присутствовать в APP_ORIGIN. HTTP допускается только на localhost
и 127.0.0.1. Настройки связи BFF с API и организации те же, что для Google.
Пустые или синтаксически неверные параметры отключают GitHub. Действительность
секрета проверяется только при обмене кода.

С 16.12.2026 проверка GitHub Client ID допускает от 8 до 255 символов.
Латинские буквы, цифры и подчёркивания могут образовывать несколько непустых
частей, разделённых точкой. Фиксированного префикса нет. Браузерная проверка
использует [пример GitHub](https://docs.github.com/en/rest/apps/oauth-applications)
`Iv1.8a61f9b3a7aba766`. Интеграционные тесты дополнительно проверяют вход
с `Ov23li12345678901234` без точки.

Внутренние POST `/api/v1/auth/oauth/github/{availability,start,callback}`
принимают тело с HMAC по провайдеру, операции и точному JSON. Группа GitHub
ограничена 120 запросами в минуту на клиента, тело до 8192 байт. Публичный
контракт описан в [документе BFF](nest-browser-session.md).

Start направляет браузер на https://github.com/login/oauth/authorize с
read:user user:email и PKCE S256. В OAuthFlow хранятся хеши state и binding,
зашифрованный AES-GCM verifier с привязкой к провайдеру, организации, хешам,
callback, returnTo и сроку действия. Для github существующее обязательное
поле nonceHash содержит SHA-256 от PKCE verifier в hex, сверяемый после
расшифровки. Для google поле сохраняет прежний смысл SHA-256 от OIDC nonce.
Схема и миграции не менялись. Условное удаление одноразовой записи предшествует
обмену кода. Срок действия 600 секунд.

API отправляет форму с code_verifier на https://github.com/login/oauth/access_token,
затем получает /user и /user/emails от https://api.github.com с версией 2022-11-28.
Общий таймаут 8 секунд, не более 64 КиБ на JSON, редиректы запрещены. GitHub не
использует OIDC. Subject берётся только из положительного десятичного id, для
чисел требуется точное представление в JavaScript. Адрес выбирается из
подтверждённых записей, предпочтение имеет primary. Публичное поле email профиля
не участвует. Токен провайдера применяется только для этих запросов.

Действует прежняя политика DCHAT_REGISTRATION_APPROVAL. При required новый
аккаунт остаётся INVITED без сессии даже после смены политики, пока пользователь
не активирован явно. Активный аккаунт той же организации может иметь по одной
идентичности Google и GitHub. Привязка, аудит auth.oauth.github.* и создание
сессии проходят в одной транзакции. При конфликте организаций или неоднозначном
совпадении вход отклоняется. Поля существующего профиля не импортируются.

### Изолированные проверки обоих провайдеров

Для TASK-003 в каждом из двух запусков integration используйте чистые PostgreSQL,
Redis, настройки и почтовую заглушку из [.github/workflows/ci.yml](../.github/workflows/ci.yml).
Запустите собранный API с обеими тестовыми подменами в отдельном процессе:

```bash
APP_ORIGIN=http://localhost:13300 node --import ./apps/api/test/google-mock.mjs --import ./apps/api/test/github-mock.mjs apps/api/dist/main.js
```

После readiness выполните по порядку:

```bash
node --test apps/api/test/integration.mjs
node --test apps/api/test/google-integration.mjs
node --test apps/api/test/github-integration.mjs
```

На отдельном чистом E2E-стенде с обоими web и теми же подменами выполните
`DCHAT_E2E_EXPIRE=1 node scripts/media-e2e.mjs --bootstrap`. Локальные серверы
фикстур слушают 127.0.0.1:3026 и 3027. Они предназначены только для одноразового
окружения CI. Тесты не проверяют внешние аккаунты или реальную регистрацию callback.

## Восстановление пароля в NestJS preview (TASK-004)

Нужны общие для BFF и API DCHAT_AUTH_SECRET, согласованные DCHAT_PUBLIC_ORIGIN
и APP_ORIGIN, а также DCHAT_NEST_ORGANIZATION_SLUG на BFF. В API настройте
DCHAT_MAIL_PROVIDER=resend, DCHAT_MAIL_FROM, DCHAT_MAIL_API_KEY и, для тестов,
DCHAT_MAIL_API_URL на перехватчик. Используйте отдельный ключ стенда. Смена
DCHAT_AUTH_SECRET инвалидирует и незавершённое восстановление. Не включайте
переписывание ссылок и отслеживание кликов для таких писем.

POST /api/v1/auth/recovery/request принимает email, organizationSlug и origin.
POST /api/v1/auth/recovery/reset принимает secret и password вместо email.
Требуются JSON до 4096 байт с Content-Length и внутренний x-dchat-proof
(HMAC-SHA256 от recovery:<операция>:<JSON>, hex). Origin должен входить в APP_ORIGIN.
Разрешён HTTPS или локальный HTTP для тестов. Подпись предназначена для закрытого
канала BFF → API. Не выставляйте внутренний API или его заголовки в браузер.

Запрос возвращает 202 и {"accepted":true} в том числе для неизвестной организации,
недоступного аккаунта и при сбое доставки. Поиск ограничен slug и нормализованным
email. Только ACTIVE tenant и ACTIVE пользователь с локальным паролем могут
получить ссылку. Общая ошибка конфигурации даёт 503. Время ответа ограничено
снизу 120 мс для обычных запросов, доставка асинхронна. Это не гарантия
одинаковой задержки под нагрузкой.

Действуют лимиты Fastify и Redis. Redis учитывает по 20 запросов и сбросов
на IP за минуту, 4 запроса на организацию и адрес в час, интервал отправки
60 секунд и 5 попыток на секрет за 15 минут. Ключи содержат HMAC вместо
открытых данных. Внутри интервала повтор получает обычный 202 без отправки,
превышение лимита даёт 429. За общим прокси IP-бюджет может быть общим.

Миграция 21 (20261216090000_password_recovery) добавляет PasswordRecovery.
В таблице одна запись на пару tenant/user с составным FK. В ней SHA-256 от
32 случайных байт в base64url, purpose password-reset, HMAC привязки к origin,
tenant, пользователю, email, версии и текущему хешу пароля. Новая выдача
заменяет старую запись. Срок 15 минут с выпуска. До подтверждения отправки
sentAt пуст и сброс невозможен. Провайдеру передаётся отдельный ключ
идемпотентности dchat-recovery-<hash>. Таймаут 5 секунд, ответ JSON до 4096 байт
с id. При ошибке удаляется только соответствующая ожидающая запись. При остановке
процесса до активации потребуется новый запрос. Погашенные или просроченные строки
заменяются следующим выпуском для этой пары. Фонового массового удаления нет.

Сброс принимает пароль длиной 12–128 символов с проверкой trim как при регистрации.
Argon2 вычисляется до захвата блокировок. Транзакция блокирует пользователя
и tenant, повторно проверяет доступность и привязку, условно погашает ровно
одну запись, меняет хеш, увеличивает tokenVersion, отзывает активные refresh
и пишет аудит. Вход повторно сверяет версию под блокировкой перед созданием
семейства сессий. Недействительные ссылки дают 400, успех — пустой 204.
Регистрация, OAuth и специальное восстановление владельца Edge независимы.

На одноразовом стенде CI проверьте заполненные схемы командой
`node --test apps/api/test/google-upgrade.mjs apps/api/test/recovery-upgrade.mjs`.
После обычных интеграционных наборов запустите
`node --test apps/api/test/recovery-integration.mjs` с mail-capture.mjs,
DCHAT_TEST_MAIL_BASE_URL и тестовыми переменными из ci.yml. Тест ждёт реальное
окно повторной отправки. Повторяйте на новых PostgreSQL и Redis. Для браузера
используйте общий сценарий media-e2e с --bootstrap на отдельном чистом стенде.

## Одобрение OAuth в NestJS preview (TASK-005)

При DCHAT_REGISTRATION_APPROVAL=required для новой OAuth-регистрации создаются
INVITED и AuthIdentity с пустым activatedAt. Переключение на automatic не
одобряет уже ожидающую заявку. Для локальной регистрации действует прежняя
проверка кода из письма.

GET /api/v1/admin/users?approval=pending доступен активным OWNER и ADMIN.
Фильтр совместим с q, role, cursor, limit и status=INVITED. Другие статусы
вместе с approval дают 400. Сервер отбирает записи текущего активного tenant
со статусом INVITED без passwordHash и EmailVerification, с ожидающей
идентичностью Google или GitHub того же пользователя и tenant. Подтверждение
email проверяет OAuth при создании identity. В очереди к обычному AdminUserView
добавляется oauthApproval с eligible=true и providers. Subject не передаётся.
Обычный список, включая status=INVITED, сохраняет прежнюю проекцию.

PATCH /api/v1/admin/users/:userId с телом {"approve":"oauth"} одобряет
заявку без смены ролей. Повтор, неподходящая запись и совмещение команды
со статусом или ролями дают 409 при достаточных правах. Устаревшая команда
не восстанавливает отключённого пользователя. Для совместимости переход
INVITED в ACTIVE через {"status":"ACTIVE"} проходит те же проверки.
У INVITED запрещён обход через промежуточные SUSPENDED/REVOKED. Восстановление
ранее отключённых пользователей и отдельное управление ролями сохраняются.

В транзакции проверяется ACTIVE tenant под FOR SHARE. Сохраняются FOR UPDATE
для actor, target и активных OWNER по id, проверка ролей, запрет менять себя
и защита последнего OWNER. Внутри блокировки повторно определяется eligibility.
При одобрении меняется статус на ACTIVE, tokenVersion увеличивается на один,
активные refresh отзываются. Аудит admin.user.oauth_approved содержит actor,
target, requestId, before/after и providers. Сессия не создаётся.

Следующий явный вход тем же способом проверяет пользователя под блокировкой,
заполняет activatedAt, пишет auth.oauth.<provider>.access_activated и создаёт
сессию. При гонке callback до одобрения остаётся pending, после него возможен
обычный вход. Для другого провайдера сохраняются проверки verified email,
привязки, конфликтов и tenant. Одобрение не создаёт вторую identity.

Используются 21 существующая миграция и прежние настройки. На отдельном
стенде с переменными CI, mail capture и обоими OAuth mocks после recovery
выполните `node --test apps/api/test/approval-integration.mjs`.
Повторяйте все пять наборов последовательно на новых PostgreSQL и Redis.

## Собственный профиль NestJS preview (TASK-006)

GET и PATCH /api/v1/profile работают с активным пользователем активного tenant из сессии.
Ответ сохраняет id, tenantId, email, roles, avatarUrl и displayName. Пустой объект, неизвестные
ключи и попытка записать read-only поля дают 400. Имя после trim занимает 2–80 единиц UTF-16.
Можно передать только изменённые поля.

| Поле | Допустимые значения | По умолчанию |
| --- | --- | --- |
| jobTitle, bio | до 80 и 280, внутренние переводы строк сохраняются | null |
| statusEmoji, statusText | до 16 и 80 | null |
| statusExpiresAt | ISO с секундами, необязательными 1–3 цифрами долей секунды и Z или ±HH:MM | null |
| presenceState | available, focus, away, dnd | available |
| accentColor | sapphire, emerald, amethyst, coral, champagne | sapphire |
| profileBadge | none, expert, leader, creator, trusted | none |

Необязательный текст очищается через null или пустую строку после trim. Для срока допускаются
null или пустая строка без пробелов. Сервер проверяет интервал (сейчас, сейчас + 31 сутки]
и возвращает UTC ISO. После истечения три поля статуса читаются как null. Физически старые
значения остаются до следующего изменения статуса. Новая запись не восстанавливает скрытые поля.
Присутствие задаётся вручную. Знак декоративный и не участвует в проверках прав.

В одной транзакции PostgreSQL блокирует строку пользователя для обновления и берёт разделяемую
блокировку tenant. Сравнение идёт с текущим видимым профилем. Если изменения отсутствуют,
возвращается 200 без записи и аудита. Иначе PATCH и profile.updated фиксируются вместе.
Аудит хранит tenant, actor, target, requestId и changedFields без содержимого полей.

Миграция 22 добавляет восемь колонок User с ограничениями длины и CHECK для списков.
Defaults задаёт БД. Для проверки на одноразовых PostgreSQL после сборки API выполнить
`node --test apps/api/test/google-upgrade.mjs apps/api/test/recovery-upgrade.mjs apps/api/test/profile-upgrade.mjs`.
Проверки 19→20 и 20→21 используют все прежние поля. В 21→22 дополнительно проверяются
новые колонки, ограничения и сохранность идентичностей, сессий, одобрений, кодов, чатов и media.
Интеграционный сценарий входит в apps/api/test/integration.mjs.
## TASK-010 · Приглашение клиента в preview

В POST /invitations передаются email и chatId клиентского чата. Роль приглашения
выводится из связанного чата. Для CLIENT/EXTERNAL возвращается CUSTOMER, для
внутреннего приглашения EMPLOYEE. Список и отзыв доступны OWNER/ADMIN организации.
Повторная выдача отменяет предыдущее ожидающее приглашение на тот же адрес в тот же чат.
База хранит хеш. Ссылка содержит секрет во фрагменте, который /invite сразу удаляет из адреса.

POST /invitations/accept с mode local создаёт ACTIVE CUSTOMER. В режиме existing
нужны действующая клиентская сессия той же организации и однозначное совпадение
нормализованного email. Пароль, профиль, роли и tokenVersion сохраняются.
Назначение или снятие CUSTOMER через редактирование ролей запрещено.
Смешанные роли не дают доступа к защищённым HTTP endpoints.

Выдача и принятие читают external_guests с общей блокировкой строки организации.
Изменение флага ждёт завершения этих транзакций. Изменения членства и внешние
приглашения сериализуются по целевому чату, принятие и отзыв блокируют приглашение.
Успешное внешнее принятие фиксирует GUEST, сессию, статус, audit и запись
идемпотентности вместе. Повторный внешний accept не выдаёт новую сессию даже
с прежним nonce. При потере ответа после успешной регистрации используйте обычный вход.

Браузер работает через существующий /api/nest BFF с HttpOnly-cookie, Origin и
X-DChat-BFF. Новых публичных маршрутов, OAuth-способов принятия или почтовой
рассылки нет. При выключенном флаге выдача и принятие получают 403 FEATURE_DISABLED.
Неистёкшие приглашения можно принять после включения, если их не отозвали.
