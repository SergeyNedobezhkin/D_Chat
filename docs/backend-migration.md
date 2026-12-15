# Журнал работ D_Chat

Документ — постоянный журнал всех работ по проекту: продуктовых решений,
документации, исправлений, обновлений, проверок, развёртывания и миграции
backend. Миграция backend является текущим направлением, а не единственной
темой журнала.

Журнал ведётся кратко: только сделанная работа, результат проверки и следующий
шаг, без подробных описаний и повторения документации. Записи добавляются сразу
после каждой работы. Статус «Завершено» ставится только после необходимых
проверок; для этапов миграции также после Docker-запуска. Непроверенные
результаты явно отмечаются как незавершённые.

Актуализировано: 2026-12-15.

## Исходная подготовка

Сначала создан `D_Chat_Продуктовая_модель_и_дорожная_карта.docx`. В нём
зафиксированы назначение продукта, текущая архитектура, реестр функций и
проблем, варианты развития backend, дорожная карта и критерии готовности ядра.
Последующие этапы консолидации выполняются на основе этого документа.

### Первичная стабилизация до объединения backend

- Обновлены Next, React, Sharp и настройки безопасности Fastify.
- Основная проверка проекта на момент стабилизации: 162/162 теста.
- Изменения отправлены на GitHub коммитом `f40cac4`.
- Убраны временные preview-процессы, вызывавшие чёрные окна.
- Восстановлен Docker-запуск на `http://localhost:3210`.
- Исправлены WSL, тайм-ауты запуска и зависания базы.
- Wrangler обновлён до 4.168.0, добавлены CA-сертификаты.
- Вход через форму браузера проверен и работает.
- Docker-тесты после тех исправлений: 6/6.
- Аккаунты, чаты и обе резервные копии не удалялись.

## Общие правила

- Целевой backend — модульный монолит NestJS/Fastify в `apps/api`.
- Edge остаётся рабочим продуктовым контуром до подтверждённого переключения.
- Новые функции параллельно в оба backend не добавляются.
- Модули переносятся небольшими частями: идентичность → чаты → сообщения → остальные функции.
- После каждого этапа проверяются тесты, сборка и обычный запуск через Docker.
- UI, данные и старые routes не переключаются и не удаляются без отдельного этапа.

## Статус этапов

| № | Этап | Статус | Подтверждение |
| --- | --- | --- | --- |
| 0 | Создать продуктовую модель, архитектуру и дорожную карту | Завершено | Создан и используется `D_Chat_Продуктовая_модель_и_дорожная_карта.docx` |
| 1 | Зафиксировать NestJS как единственный целевой backend | Завершено | Архитектурное правило записано; Docker-запуск подтверждён |
| 2 | Создать parity-матрицу и integration-проверки на PostgreSQL/Redis | Завершено | 7 integration-сценариев проходят на реальных сервисах |
| 3 | Исправить tenant-aware связи, монотонный read marker и payload hash | Завершено | 10 integration-сценариев и оба Docker-запуска проходят |
| 4 | Переносить идентичность → чаты → сообщения → остальные функции | Завершено в подтверждённом объёме: идентичность, приглашения, INTERNAL GROUP/DIRECT/CHANNEL, участники, контакты и directory search, удаление чатов, личные pins, глобальные и chat notification preferences, пересылка, pinned topics, реакции, создание жалоб, admin review, admin audit и admin users list/update перенесены; CLIENT ждёт отдельного решения о customer/meeting | 48 integration-сценариев, 49 TAP-тестов проходят; неблокированные малые backend-срезы исчерпаны |
| 5 | Подключить UI через адаптер и feature flag | В работе | Edge по умолчанию; NestJS preview за флагом: login/logout, refresh/me, чаты, история, отправка текста, read receipts, ответы с цитатой, пересылка текста, реакции и создание жалоб; остальные mutations отключены |
| 6 | Проверить перенос данных на копии, сравнение и rollback | Не начат | Production-данные не изменяются |
| 7 | Превратить старые routes в proxy/BFF либо удалить | Не начат | Только после успешного переключения и отдельного подтверждения |

## Что сделано

### Этап 1 — целевая архитектура

- В `docs/architecture.md` закреплён NestJS/Fastify как единственный целевой backend.
- Зафиксирован запрет параллельной реализации новых функций в Edge и NestJS.
- Edge сохранён как рабочий контур на время миграции.
- Обычный Docker Compose запуск пересобран и проверен.

### Этап 2 — parity и интеграционная основа

- Создана `docs/backend-parity.md` с фактическими различиями Edge и NestJS.
- Добавлен `apps/api/test/integration.mjs` без дополнительных библиотек.
- Добавлена команда `npm run api:test:integration`.
- Integration-тест выполняется одноразовым контейнером во внутренней Docker-сети.
- Проверяются readiness PostgreSQL/Redis, аутентификация, refresh rotation, tenant-scoped чаты и Redis-backed tenant limits.
- Тест создаёт отдельного tenant с уникальной меткой и удаляет только его данные.
- В `apps/api/src/modules/chat/chat.service.ts` исправлена ошибка PostgreSQL `uuid = text` в агрегате непрочитанных сообщений.

### Этап 3 — фундаментальные исправления

- 3.1: добавлены tenant-aware ключи и FK; PostgreSQL отклоняет межtenant-связи.
- 3.2: `lastReadAt` обновляется только вперёд и хранит `createdAt` сообщения.
- 3.3: добавлен SHA-256 payload hash; повтор возвращает сообщение, изменённый payload получает 409.
- Обновлена `docs/backend-parity.md`; ограничения этапа 3 сняты.

### Этап 4 — перенос модулей

- Добавлен `GET /auth/me` с актуальными tenant/user данными и без секретов.
- Добавлены `GET/PATCH /profile` для существующих полей `displayName`/`avatarUrl`; обновление имени имеет атомарный audit.
- Проверены anonymous access, logout, revoke-all и refresh replay defense.
- Добавлены `POST /auth/register` и `POST /auth/verify-email`; до подтверждения tokens не выдаются.
- Регистрация использует payload hash, Redis rate limits и tenant-aware записи PostgreSQL.
- Email-код одноразовый, ограничен пятью попытками и 15 минутами; в БД только hashes.
- Добавлен изолированный Docker mail capture для integration-проверок; production использует Resend.
- В `POST /auth/register` перенесён атомарный owner bootstrap только для пустой базы и явно заданных учётных данных; повтор nonce выдаёт новую сессию.
- Добавлены `POST /invitations` для OWNER/ADMIN и `POST /invitations/accept` для новых internal-пользователей с ролью EMPLOYEE.
- Tokens приглашений хранятся только как hashes; принятие атомарно, с tenant-aware связями, audit и payload hash идемпотентности.
- Добавлены `GET /invitations` со статусом, поиском и keyset-пагинацией и `DELETE /invitations/:invitationId`; оба для OWNER/ADMIN и tenant-scoped.
- Отзыв разрешён только для PENDING, атомарен с audit; параллельные повторы принятия с одним nonce сериализуются в PostgreSQL.
- `POST /invitations/accept` поддерживает `mode: existing` с optional bearer auth; существующий пользователь сохраняет имя, пароль, роль и tenant.
- Payload hash режима existing связывает запрос с пользователем; anonymous, неверный аккаунт и изменённый replay отклоняются.
- `POST /invitations` принимает optional `chatId` только для INTERNAL GROUP/CHANNEL; принятие атомарно создаёт MEMBER membership и не меняет существующую роль.
- Повторное приглашение отзывает только PENDING того же email и чата; workspace и другие чаты не затрагиваются. Добавлена шестая tenant-aware Prisma-миграция.
- Добавлен `POST /chats` для INTERNAL GROUP: атомарные memberships, audit/outbox, проверка ACTIVE участников tenant и идемпотентность по nonce/payload hash.
- Добавлена седьмая Prisma-миграция; повтор nonce возвращает актуальный chat summary, изменённый payload отклоняется с 409.
- Проверенный срез идентичности и INTERNAL GROUP отправлен на GitHub коммитом `5d68236`.
- `POST /chats` поддерживает DIRECT ровно с одним ACTIVE-участником того же tenant; повтор пары возвращает существующий чат без новых audit/outbox.
- Добавлены симметричный `directKey`, защита от параллельных дублей и поддержка старых DIRECT без ключа. Добавлена восьмая Prisma-миграция.
- `POST /chats` поддерживает INTERNAL CHANNEL для OWNER/ADMIN; владелец публикует, MEMBER читает канал, но получает 403 `POSTING_DISABLED` при отправке.
- Добавлено `canPost` с учётом CHANNEL-приглашений и сохранением существующих прав. Девятая Prisma-миграция возвращает read-only права старым MEMBER каналов.
- Исправлена ошибка нового integration-теста: anonymous-запрос больше не получает owner token; production-код не менялся.
- Добавлены `POST /chats/:chatId/members` и `DELETE /chats/:chatId/members/:userId` для INTERNAL GROUP/CHANNEL: RBAC, ACTIVE-пользователи того же tenant, идемпотентность, атомарный audit и read-only CHANNEL MEMBER.
- DIRECT имеет неизменный состав; unsupported external/client-контур не допускается к управлению участниками до отдельного решения.
- Добавлен `DELETE /chats/:chatId` для chat owner или tenant OWNER/ADMIN; удаление, audit и cascade связанных приглашений атомарны. Новая миграция не потребовалась.
- Добавлены `GET/PUT /pinned-conversations`: до 8 личных чатов, ordered replacement, tenant/member isolation, фильтрация stale pins и атомарный audit.
- Параллельные замены сериализуются PostgreSQL row lock; десятая Prisma-миграция добавляет tenant-aware `UserConversationPin`.
- Добавлены `GET/PATCH/DELETE /conversations/:conversationId/notification-preferences`: режимы all/mentions/muted, call notifications, ограниченный или бессрочный mute и нормализация истёкшего mute.
- Partial updates сериализуются PostgreSQL row lock, update/reset атомарны с audit; одиннадцатая миграция добавляет tenant-aware настройки с cascade.
- В `POST /chats/:chatId/messages` добавлена пересылка через `forwardedFromMessageId`: наследование текста/типа, tenant/member isolation и учёт источника в payload hash.
- Двенадцатая миграция добавляет tenant-aware FK с отвязкой при удалении источника; deleted/non-member/cross-tenant источники отклоняются.
- Добавлены `GET/PUT/DELETE /conversations/:conversationId/pin`: один общий pin на чат, замена, идемпотентное снятие, RBAC/canPost и атомарный audit.
- Тринадцатая миграция добавляет tenant-aware `ConversationPin`; безопасный ответ обрезает Unicode-текст до 240 символов, а stale/deleted/cross-chat содержимое не раскрывается и не удаляет более новый pin.
- Четыре проверенных среза от личных pins до pinned topics отправлены коммитом `7b87729`.
- Добавлен `POST /conversations/:conversationId/messages/:messageId/reactions`: allowlist emoji, переключение, count/mine в истории и summary, nonce с payload hash и сроком 7 дней, атомарные audit/outbox.
- Четырнадцатая миграция добавляет tenant-aware `MessageReaction` и `OperationRequest`; параллельные toggle сериализуются message row lock, повторы не создают новых событий.
- Проверенный срез реакций отправлен коммитом `a2afda3`.
- Добавлен `POST /messages/:messageId/report`: reason/details, запрет self-report, дедупликация повторов, tenant/member isolation и атомарный audit без нового outbox.
- Пятнадцатая миграция добавляет tenant-aware `MessageReport`; параллельные жалобы сериализуются message row lock, удаление автора ограничено, удаление чата очищает жалобы cascade.
- Добавлены `GET /admin/reports` с фильтрами и keyset-пагинацией и `PATCH /admin/reports/:reportId` для OWNER/ADMIN; review сериализуется row lock и атомарно пишет before/after audit без outbox.
- Проверены права, чужой tenant, вторая страница, все статусы, resolution по умолчанию и повторные/параллельные PATCH; новая миграция не потребовалась.
- Добавлен `GET /admin/audit` для OWNER/ADMIN с фильтрами action/actorId, keyset-пагинацией, данными актора, безопасным metadata и tenant isolation; `conversationId` пока всегда null, новая миграция не потребовалась.
- Добавлен read-only `GET /admin/users` для OWNER/ADMIN с поиском, фильтрами нативных roles/status и keyset-пагинацией; секреты не возвращаются, legacy accountType не имитируется, новая миграция не потребовалась.
- Добавлен `PATCH /admin/users/:userId`: owner-only управление ролями и администраторами, запрет self-change, защита последнего активного OWNER под row locks, атомарный audit и отзыв access/refresh после реального изменения; гонка двух OWNER проверена.
- Добавлены глобальные `GET/PATCH /notifications/preferences`: пять boolean-настроек, defaults, tenant/user isolation, сериализация partial updates и атомарный audit; шестнадцатая миграция добавляет tenant-aware настройки. Subscriptions и Web Push не переносились.
- Добавлены `GET/POST/DELETE /contacts`: поиск и лимит, ACTIVE/tenant isolation, нативные roles/status без имитации расширенного профиля, запрет self-contact, идемпотентные повторы и атомарный audit.
- Семнадцатая миграция добавляет tenant-aware `Contact`; integration выявил гонку параллельного upsert, исправленную атомарным `createMany(skipDuplicates)` и проверенную повторными прогонами.
- Добавлен `GET /users/search`: ACTIVE/tenant isolation, исключение viewer, поиск по имени/email, exact-first ordering и лимит 1–50; расширенный профиль не имитируется, новая миграция не потребовалась.
- Integration directory search усилен кириллицей, case-insensitive exact-first и литеральными `%`/`_`; изменения отправлены коммитом `31ed8d8`.
- Создание CLIENT не переносилось: сначала нужно решение о customer/accountType и legacy `roomType`/`securityLevel`; approval, customer/external и ADMIN chat-приглашения также не переносились.
- OAuth, owner recovery, расширенные поля профиля и avatar upload не переносились.
- Финальная сверка parity: неблокированные малые backend-срезы исчерпаны. CLIENT/admin chats/overview и расширенный профиль ждут продуктовых решений; media, звонки, Web Push и feature flags остаются отдельными этапами; bootstrap относится к подключению UI.

### Этап 5 — подключение UI

- Добавлены `app/backend.ts` и `DCHAT_UI_BACKEND=edge`; Edge login/logout/providers/bootstrap/messages работают через адаптер.
- За `DCHAT_UI_BACKEND=nestjs` добавлен preview: bearer login/logout, refresh/me, список чатов, pins и история с нормализацией ответов.
- Access token хранится в памяти, refresh token — в `sessionStorage`; параллельные 401 используют один refresh и один retry.
- Исправлено восстановление сессии: атомарная refresh-транзакция получила timeout 15 секунд; при temporary 5xx/network ошибках refresh token сохраняется, при 401/403 или некорректной session payload удаляется.
- Адаптер возвращает `conversationPage` с limit 50, hasMore, шестью preview по 30 сообщений и cursor следующей страницы; чаты вне preview получают пустую начальную историю. Cursor сообщений сохраняет хронологию и корректно кодируется.
- UI загружает следующие страницы списка чатов по cursor по требованию и дедуплицирует их. Read-only часть preview завершена в подтверждённом объёме; этап 5 остаётся в работе для mutations.
- Текстовые сообщения отправляются через NestJS-адаптер с `clientMessageId`; optimistic UI заменяет локальное сообщение нормализованным ответом. Вложения, стикеры, медиа и остальные неподключённые mutations отключены.
- Read receipts подключены через NestJS-адаптер к существующему `POST /chats/:chatId/read` с HTTP 204 и монотонным `lastReadAt`. Сохранены проверка видимого чата, защита от дублей, retry backoff и сброс unread только после успеха; Edge fallback не изменён.
- Ответы подключены через `replyToMessageId`: краткая цитата сохраняется в ответе API, истории и после перезагрузки UI; недоступные и удалённые источники отклоняются.
- Текстовая пересылка подключена через `forwardedFromId` → `forwardedFromMessageId`; optimistic UI, rollback и Edge fallback сохранены. В NestJS preview пересылаются только текстовые сообщения; стикеры, медиа и вложения отклоняются.
- Реакции подключены через NestJS-адаптер с `emoji` и `clientNonce`; optimistic update, защита от повторного клика, rollback и синхронизация count/mine сохранены. Edge fallback не изменён.
- Создание жалоб подключено к `POST /messages/:messageId/report` с `reason`/`details`/`clientNonce`; HTTP 201 и дедуплицированный 200 обрабатываются, повторный клик блокируется, Edge fallback сохранён. Admin review в UI остаётся отдельным срезом.
- Поиск, выбор чата, история, копирование и выход сохранены. Регистрация и OAuth остаются на Edge.
- CSP разрешает только явно настроенный `DCHAT_NEST_API_ORIGIN` и только в NestJS-режиме; production по умолчанию остаётся на Edge.

### Обслуживание — перенос Docker Desktop

- Диски Docker перенесены с C: в `L:\DockerDesktop`; старый диск и временная копия удалены только после проверок и холодного перезапуска.
- Очищены 5,849 ГБ build cache и около 1,30 ГиБ старых установщиков/дампов; образы, контейнеры и volumes не удалялись.
- Docker Desktop 4.100.1 запускается из `L:\Docker`; рабочие диски находятся в `L:\DockerDesktop`. Пустой диск новой установки на C:, временный backup и установщик удалены после проверок.
- Свободное место после всех проверок: C: 37,30 ГиБ, L: 53,44 ГиБ.

## Последние подтверждённые проверки

- Первый UI-срез: сборки, lint и typecheck успешны, unit 164/164; обычные Web/NestJS/PostgreSQL/Redis healthy, 5 HTTP-проверок возвращают 200, `DCHAT_UI_BACKEND=edge`.
- В браузере сессия восстановлена через адаптер, рабочая область и существующий чат открылись; страница приглашения отображается, временная вкладка закрыта.
- Полный регресс этапов 3–4: unit 162/162; сборка, lint и typecheck — успешно.
- Integration: 48 сценариев, 49 TAP-тестов на реальных PostgreSQL/Redis; два прогона с новыми случайными Unicode-данными успешны, без пропусков; между прогонами выдержано полное 60-секундное окно rate limit.
- Все 17 Prisma-миграций применены; схема базы актуальна.
- Обычный Docker восстановлен после integration; Web, NestJS, PostgreSQL и Redis healthy, все 5 HTTP/readiness-проверок возвращают 200 на портах 3000/3001.
- После integration тестовые tenants/users/chats/messages/reactions/reports/operation requests/outbox/audit/preferences/contacts удалены (`0|0|0|0|0|0|0|0|0|0|0`); запущены 4 обычных контейнера, mail capture удалён.
- Перенос Docker проверен холодным перезапуском: 8 образов, 5 контейнеров, 3 volumes и контрольные данные сохранены.
- Read-only UI preview: полный регресс 166/166, сборки, lint и typecheck успешны; integration — 48 сценариев и 49/49 TAP-проверок.
- В браузере проверены NestJS login, direct chat, порядок сообщений, read-only guards, refresh/me после перезагрузки и logout 204 с очисткой token; обращений к Edge API не было.
- Edge rollback проверен на прежней сессии и чате с рабочим composer; 4 контейнера healthy, 5 HTTP-проверок возвращают 200. Временный tenant и mail capture удалены.
- Исправление refresh: полный регресс 167/167, сборки, lint и typecheck успешны; integration — 48 сценариев, 49 TAP-проверок, 48 passed и 1 ожидаемый skip первичного owner bootstrap на непустой базе.
- Пять перезагрузок NestJS UI и контрольная перезагрузка после integration сохранили сессию и открыли чат без формы входа. Обычные 4 контейнера healthy, 5 HTTP-проверок возвращают 200, свежих P2028 нет; mail capture удалён, ручной preview tenant сохранён, активен `DCHAT_UI_BACKEND=nestjs`.
- Срез пагинации: полный регресс 169/169, сборки, lint и typecheck успешны; integration — 48 сценариев, 49 TAP-проверок, 48 passed и 1 ожидаемый skip первичного owner bootstrap на непустой базе.
- В браузере на семи временных чатах и 35 Unicode-сообщениях проверены начальные 30 сообщения (06–35), загрузка старшей страницы (01–35), отсутствие дублей и пустая история чата вне preview. Временные чаты удалены; исходный чат и сессия сохранились после перезагрузки, 4 контейнера healthy, 5 HTTP-проверок возвращают 200.
- Добавлен tenant/member-scoped `GET /chats/:chatId`; адаптер точечно догружает отсутствующие на первой странице pins и notification target, игнорируя недоступные stale-чаты. Полный регресс 170/170, сборки, lint и typecheck успешны; integration — 49 сценариев, 50 TAP-проверок, 49 passed и 1 ожидаемый skip первичного owner bootstrap на непустой базе.
- В браузере на 53 временных чатах проверены чат вне первых 50, открытие notification deep link, отображение в pins и очистка query string. Временные чаты удалены, исходные pins восстановлены; чат «Анна Тестовая» и сессия сохранились после перезагрузки. 4 контейнера healthy, 5 HTTP-проверок возвращают 200, свежих P2028 нет; активен NestJS read-only preview.
- Подгрузка списка чатов: полный регресс 171/171, сборки, lint и typecheck успешны. В браузере проверено 50 → 53 уникальных чатов без дублей и открытие чата второй страницы.
- Все 52 временных чата удалены; исходный чат и сессия сохранились после перезагрузки. 4 контейнера healthy, 5 HTTP-проверок возвращают 200, свежих P2028 нет; активен NestJS read-only preview.
- Отправка текста: полный регресс 172/172, сборки, lint и typecheck успешны; integration — 49 сценариев, 50 TAP-проверок, 49 passed и 1 ожидаемый skip первичного owner bootstrap. Payload hash идемпотентности подтверждён на реальных PostgreSQL/Redis.
- В браузере Unicode-сообщение отправлено через NestJS с HTTP 201; после перезагрузки сессия сохранена, дублей нет, в PostgreSQL ровно одна запись. Неподключённые controls и file input отключены; 4 контейнера healthy, 5 HTTP-проверок возвращают 200, свежих P2028 нет, mail capture удалён.
- Read receipts: полный регресс 173/173, сборки, lint и typecheck успешны; integration — 49 сценариев, 50 TAP-проверок, 49 passed и 1 ожидаемый skip первичного owner bootstrap. Монотонность `lastReadAt` подтверждена на реальных PostgreSQL/Redis.
- В браузере новое входящее сообщение показало unread 1, открытие чата отправило NestJS POST с HTTP 204 и сбросило счётчик. После перезагрузки сессия и нулевой unread сохранились; `lastReadAt` совпал с `createdAt` сообщения, receipt записан. 4 контейнера healthy, 5 HTTP-проверок возвращают 200, свежих P2028 нет, mail capture удалён.
- Ответы на сообщения: полный регресс 174/174, сборки, lint и typecheck успешны; integration — 50 сценариев, 51 TAP-проверка, 50 passed и 1 ожидаемый skip первичного owner bootstrap. Проверены цитата, идемпотентность и отклонение cross-chat/deleted источников.
- В браузере Unicode-ответ отправлен через NestJS с HTTP 201; после перезагрузки сессия, автор и цитата сохранились, дублей нет, в PostgreSQL ровно одна запись с верным `replyToMessageId`. 4 контейнера healthy, 5 HTTP-проверок возвращают 200, свежих P2028 нет, mail capture удалён.
- Реакции: полный регресс 175/175, сборки, lint и typecheck успешны; integration — 50 сценариев, 51 TAP-проверка, 50 passed и 1 ожидаемый skip первичного owner bootstrap. Проверены toggle, идемпотентность, агрегаты и tenant/member isolation.
- В браузере 🔥 добавлена и удалена через NestJS с HTTP 201 и `active: true/false`; оба состояния сохранились после перезагрузки, в PostgreSQL подтверждены count 1 → 0. 4 контейнера healthy, 5 HTTP-проверок возвращают 200, свежих P2028 нет, mail capture удалён.
- Пересылка текста: полный регресс 176/176, сборки, lint и typecheck успешны; integration — 50 сценариев, 51 TAP-проверка, 50 passed и 1 ожидаемый skip первичного owner bootstrap. Источник, идемпотентность и tenant/member isolation подтверждены на реальных PostgreSQL/Redis.
- В браузере Unicode-источник и его пересланная копия созданы через NestJS с HTTP 201; после перезагрузки сессия, оба сообщения и метка «Переслано» сохранились, в PostgreSQL подтверждена связь `forwardedFromMessageId`. 4 контейнера healthy, 5 HTTP-проверок возвращают 200, свежих P2028 нет, mail capture удалён.
- Повторный регресс всех срезов: unit 176/176, сборки, lint и typecheck успешны; integration — 50 passed и 1 ожидаемый skip. После перезагрузки сессия, цитата и пересланное сообщение сохранились; refresh/me/chats/messages и read receipt прошли через NestJS без обращений к Edge API. 4 контейнера healthy, 5 HTTP-проверок возвращают 200, свежих ошибок в логах нет.
- Создание жалоб: полный регресс 177/177, сборки, lint и typecheck успешны; integration — 50 сценариев, 51 TAP-проверка, 50 passed и 1 ожидаемый skip первичного owner bootstrap. Валидация, дедупликация, audit и tenant/member isolation подтверждены на реальных PostgreSQL/Redis.
- В браузере жалоба `data_leak` с Unicode-комментарием создана через NestJS с HTTP 201; повтор вернул 200 и закрыл форму. В PostgreSQL осталась одна жалоба `open` и один audit. 4 контейнера healthy, 5 HTTP-проверок возвращают 200, свежих ошибок в логах нет, mail capture удалён.

## Этап 3 дорожной карты «Консолидировать ядро»

Нумерация выше относится к прежнему плану миграции. Новые записи следуют разделу 11 дорожной карты.

### 2026-12-15 · Веха 0 · Автоматическая проверка API (пункты 10.3 и 12.1)

- [Коммит fc8a01a](https://github.com/SergeyNedobezhkin/D_Chat/commit/fc8a01a) добавил push для migration/backend-consolidation и отдельный integration job. [GitHub Actions №49387297974](https://github.com/SergeyNedobezhkin/D_Chat/actions/runs/49387297974) подтвердил success для verify и integration, включая Prisma migrate deploy и запуск test:integration с PostgreSQL 16, Redis 7.4.9 и тестовой почтой.
- Локально на Node 22 из чистого архива прошли сборки, lint, typecheck и 177/177 unit. В изолированной БД применены 17 миграций. Два запуска с новыми UUID дали по 51/51 TAP (50 сценариев и родительский тест), включая создание владельца. После второго прогона 0 tenants, в логе API 0 P2028. Временные сервисы и данные удалены.
- Обычный Docker после проверки — 4 healthy. Web /, /api/health, /api/auth/providers и API /health/live, /health/ready под /api/v1 вернули 200. Chrome в чистых контекстах проверил форму входа Edge и NestJS без авторизации.

### 2026-12-15 · Веха 1 · Личные закреплённые чаты

- Этап 3, подключение UI к целевому API. Оба пути принимают conversationIds и возвращают pinnedConversationIds. Добавлена запись NestJS PUT, включая CORS для разрешённых origins. Проверены восемь UUID, смена порядка и очистка.
- Сборки, lint, typecheck и 178/178 unit прошли. Два запуска с новыми UUID дали по 51/51 TAP. Четыре обычных сервиса healthy, пять HTTP 200. Chrome на отдельных аккаунтах Edge и NestJS подтвердил закрепление и снятие (PUT 200), оба состояния сохранились после reload. Для UI использован отдельный Redis после 429 на регистрации тестового владельца.

### 2026-12-15 · Веха 2 · Проектирование переноса

- Этап 3, миграция данных и rollback. [Черновик](data-migration.md) сопоставляет Drizzle и Prisma, описывает реестр ID, объекты, сессии, контрольные сверки и репетицию отката до и после открытия записи. Ожидает решения владельца продукта. Перенос и репетиция не проводились.

### 2026-12-15 · Веха 1 · Настройки уведомлений чата

- Этап 3, подключение UI к целевому API. Chrome проверил переключение muted ↔ all через PATCH с mutedUntil=null и сохранение после reload на обоих API. После таймаута чтения ответа Playwright в Edge повторная проверка по запросу и UI прошла.
- Сборки, lint и typecheck прошли, unit 179/179. Два прогона с разными UUID по 51/51 TAP. Обычный Docker — 4 healthy, пять HTTP 200.

### 2026-12-15 · Веха 1 · Глобальные настройки уведомлений

- Этап 3, подключение UI к целевому API. В настройках NestJS доступны пять флагов API. Chrome на Edge и NestJS проверил пять доступных переключателей, выключение и включение звука после reload. В preview обращений к Edge API не было.
- Сборки, lint и typecheck прошли, unit 180/180. Два прогона с разными UUID по 51/51 TAP. Обычный Docker — 4 healthy, пять HTTP 200.

### 2026-12-15 · Веха 1 · Закреплённая тема

- Этап 3, подключение UI к целевому API. В Chrome на обоих API закрепили Unicode-сообщение, заменили другим и сняли тему с перезагрузкой после каждого действия. Исправлена типизация JSON. Промежуточный ранний запуск получил 429 Fastify, повтор после окна лимита прошёл без изменения лимитов.
- Сборки, lint и typecheck прошли, unit 181/181. Два прогона с разными UUID по 51/51 TAP. Обычный Docker — 4 healthy, пять HTTP 200.

### 2026-12-15 · Веха 1 · Профиль

- Этап 3, подключение UI к целевому API. В Chrome на обоих путях изменено имя с кириллицей и иероглифом. Новое имя сохранилось при перезагрузке, в NestJS отправлено только displayName.
- Сборки, lint и typecheck прошли, unit 182/182. Два прогона с разными UUID по 51/51 TAP. Обычный Docker — 4 healthy, пять HTTP 200.

### 2026-12-15 · Веха 1 · Чаты, участники и контакты

- Этап 3, подключение UI к целевому API. После сверки общих контрактов поиска и ChatSummary подключены создание и удаление, управление составом и контакты. Проверены обе версии в Chrome с разными UUID и Unicode, добавление и удаление участника группы, удаление группы, контакт после reload, удаление контакта и создание DIRECT. Мобильный вход в профиль и контакты проверен при 390×844.
- Сборки, lint и typecheck прошли, unit 183/183. Два прогона с разными UUID по 51/51 TAP. Обычный Docker — 4 healthy, пять HTTP 200.

### 2026-12-15 · Веха 1 · Приглашения и регистрация

- Этап 3, подключение UI к целевому API. Chrome в обоих режимах проверил выдачу и принятие ссылки в отдельном профиле, затем доступ к чату. NestJS прошёл регистрацию 202, подтверждение 200 через локальную почту и reload. В Edge проверена блокировка при отсутствии почты, полная отправка письма Edge не выполнялась.
- Сборки, lint и typecheck прошли, unit 184/184. Два прогона с разными UUID по 51/51 TAP. Обычный Docker — 4 healthy, пять HTTP 200.

### 2026-12-15 · Веха 1 · Администрирование

- Этап 3, подключение UI к целевому API. Для OWNER/ADMIN в NestJS preview доступны жалобы и решения, аудит, пользователи и внутренние приглашения. Сверены разделы Edge и DTO NestJS. Сохранены множественные роли и статусы NestJS. Сводка, управление чатами из админки и approval остаются за рамками этого среза.
- Браузер обнаружил ошибку фильтра маршрутов при ID вида report_UUID. Добавлена регрессия в тест адаптера. Исправлены навигация через Next Link и hover для сенсорных устройств. После правок прошли сборки, lint, typecheck и 185/185 unit. Применены 17 миграций, два независимых прогона PostgreSQL/Redis с новыми UUID дали по 51/51 TAP без пропусков и P2028. До браузерных тестов в БД осталось 0 организаций. Обычный Docker — 4 healthy, пять HTTP 200.
- Chrome в Edge и NestJS проверил переход жалобы из open в reviewing и resolved с сохранением текста решения, загрузку аудита и списка пользователей. В NestJS дополнительно проверены запрет изменения своего статуса, приостановка и восстановление участника, добавление и снятие SUPPORT, создание и отзыв приглашения.

## Следующее действие

Ревью этапа 3 и согласование [проекта переноса](data-migration.md). До production требуется Next BFF с refresh в HttpOnly cookie. Edge остаётся режимом по умолчанию. Перенос данных и смена production требуют отдельного решения владельца.
