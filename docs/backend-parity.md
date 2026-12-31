# Parity-матрица backend

Матрица сравнивает фактически присутствующие возможности `app/api` (Edge) и
`apps/api` (NestJS). Наличие кода не означает production-готовность. NestJS —
единственный целевой backend; Edge остаётся рабочим контуром на время миграции.

| Область | Текущий Edge API | NestJS API | Следующий этап |
| --- | --- | --- | --- |
| Вход и выход | Email/пароль, серверная cookie-сессия | Email/пароль, access JWT, refresh/logout | Идентичность |
| Регистрация и подтверждение email | Есть | Обычная email/пароль регистрация, идемпотентность, Redis rate limits, одноразовый email-код и атомарный owner bootstrap | Идентичность |
| Восстановление локального пароля | Только специальный bootstrap владельца | TASK-004, NestJS preview. Одноразовая email-ссылка для ACTIVE local в ACTIVE организации, отзыв всех сессий, ручной вход. OAuth-only и pending исключены | Проверка перед переключением |
| OAuth/OIDC | Google/GitHub, PKCE/state | Google OIDC и GitHub OAuth в preview через BFF, PKCE S256, verified email и approval | TASK-005. В NestAdmin доступна очередь OAuth и подтверждение для OWNER/ADMIN |
| Текущий пользователь и профиль | `auth/me`, расширенный профиль и avatar | `GET /auth/me`, `GET/PATCH /profile`, приватный avatar. Должность, bio, ручное присутствие, временный статус, цвет и знак в preview | Идентичность |
| Отзыв сессий | Выход текущей сессии | Logout и revoke-all с `tokenVersion` | Идентичность |
| Приглашения | Создание, принятие, отзыв, одобрение | Создание, список с фильтрами/пагинацией, отзыв и однократное принятие новым либо аутентифицированным существующим internal-участником без смены его учётных данных; приглашения в INTERNAL GROUP/CHANNEL с атомарной MEMBER membership; hash tokens, RBAC, tenant isolation и идемпотентность; TASK-010 добавляет CUSTOMER/GUEST только по приглашению в CLIENT/EXTERNAL, без OAuth accept и назначения ADMIN | Идентичность |
| Список чатов | Выдаётся через bootstrap/conversations | `GET /chats`, keyset `GET /chats/page`, tenant/member-scoped `GET /chats/:chatId` | Чаты |
| Создание и удаление чата | Есть | Создание INTERNAL GROUP, DIRECT и CHANNEL с memberships, audit/outbox и идемпотентностью; DIRECT дедуплицирует пару, CHANNEL доступен OWNER/ADMIN и имеет read-only MEMBER с `canPost`; удаление чата владельцем или tenant OWNER/ADMIN атомарно с audit и cascade связанных приглашений, проверено на GROUP; CLIENT создаёт внутренний пользователь, сервер назначает EXTERNAL, прямое добавление CUSTOMER недоступно | Чаты |
| Участники и контакты | Есть | Чтение в summary; добавление внутренних ACTIVE-пользователей того же tenant в INTERNAL GROUP/CHANNEL и CLIENT/EXTERNAL, удаление участников в рамках одного чата, RBAC, идемпотентное добавление и атомарный audit; DIRECT имеет неизменный состав, CHANNEL MEMBER остаётся read-only; `GET/POST/DELETE /contacts` и `GET /users/search` с поиском, лимитами, exact-first ordering, ACTIVE/tenant isolation, нативными roles/status без имитации расширенного профиля; contact mutations имеют атомарный audit; передачи владения в Edge нет | Чаты |
| Закреплённые чаты и настройки чата | Есть | Личные `GET/PUT /pinned-conversations`: до 8 чатов, ordered replacement, tenant/member isolation, stale-pin filtering, атомарный audit и сериализация параллельных замен; `GET/PATCH/DELETE /conversations/:conversationId/notification-preferences`: all/mentions/muted, call notifications, ограниченный или бессрочный mute, нормализация истёкшего mute, атомарный audit и сериализация partial updates; `GET/PUT/DELETE /conversations/:conversationId/pin`: один общий pin, RBAC/canPost, замена, идемпотентное снятие, безопасный Unicode-summary и атомарный audit | Сообщения |
| Сообщения | GET/POST, ответы и пересылка | GET/POST, ответы и пересылка через `forwardedFromMessageId` в том же POST: наследование текста/типа, tenant/member isolation, исключение удалённых источников, tenant-aware FK с отвязкой при удалении и учёт источника в payload hash; UI preview подключает пересылку текста через NestJS-адаптер | Сообщения |
| Read receipts | Есть | Есть; монотонный `lastReadAt`; UI preview подключён через NestJS-адаптер | Перенос сообщений |
| Реакции | Есть | `POST /conversations/:conversationId/messages/:messageId/reactions`: разрешённые emoji, count/mine в сообщениях и summary, nonce с payload hash, атомарные audit/outbox и tenant/member isolation; UI preview подключён через NestJS-адаптер | Завершено |
| Жалобы | Есть | `POST /messages/:messageId/report`: reason/details, запрет self-report, повторная дедупликация, tenant/member isolation и атомарный audit; создание жалобы в UI preview подключено через NestJS-адаптер; `GET /admin/reports` с фильтрами/keyset-пагинацией и `PATCH /admin/reports/:reportId` для OWNER/ADMIN с атомарным review/audit; в preview подключены список, фильтр статуса и решения модератора | Завершено |
| Идемпотентная отправка | `clientMessageId` в активном сценарии | `clientMessageId`, SHA-256 payload hash и HTTP 409 при конфликте | Перенос сообщений |
| Realtime | Polling | Socket.IO через одноразовый ticket BFF, повторная авторизация, HTTP-сверка и резервный опрос | Только внутренние чаты preview. CUSTOMER и внешние чаты остаются на HTTP. См. realtime.md |
| Вложения и media | Upload/download/delete, avatar | MediaObject, MediaCleanup, загрузка, проверка содержимого, Range, удаление, сообщения и копирование, фото профиля и UI preview | Веха 3, [утверждённая модель](media-model.md) |
| Звонки | P2P signaling, история, TURN credentials | Нет | Флаг и явное состояние UI на 2–4 недели, перенос первым после переключения |
| Уведомления | Preferences, subscriptions, Web Push | Глобальные `GET/PATCH /notifications/preferences`: пять boolean-настроек, defaults, tenant/user isolation, сериализация partial updates и атомарный audit; подписки и долговечная очередь Web Push сообщений работают в NestJS preview | Проверено с mock-провайдером, реальная доставка не подтверждена |
| Tenant/RBAC | Tenant-scoped session и membership | Tenant-scoped JWT, RBAC и membership | Сохранить и проверять во всех этапах |
| Tenant limits | Нет эквивалентного NestJS policy API | Redis-backed limits для owner/admin | Уже есть в NestJS |
| CRM/outbox | Метаданные и продуктовый outbox | Transactional outbox, Redis Stream, retry | Сохранить; нужен внешний consumer |
| Администрирование | Пользователи, чаты, приглашения, жалобы, аудит | Tenant limits, outbox retry, admin review жалоб, чтение audit и users list/update с нативными roles/status NestJS без имитации legacy accountType; RBAC, защита последнего OWNER, атомарный audit и отзыв сессий; `conversationId` в audit пока nullable; в preview доступны жалобы, аудит, список и изменение пользователей, внутренние приглашения. TASK-008 (2026-12-23) добавляет начальный «Обзор» с четырьмя статусами пользователей, chatsTotal, действующими приглашениями, активными жалобами, объёмом сообщений за сутки, тремя флагами и шестью последними событиями. TASK-009 (2026-12-23) добавляет каталог всех чатов организации только для чтения. Карточка с подробностями, изменение чатов, поля roomType, securityLevel и status не перенесены | После основных модулей |
| Feature flags | Шесть функций | Три настройки tenant в NestAdmin, effective GET и серверные запреты записи и пересылки | Звонки, внешние гости и CRM вне TASK-007 |
| Health | Проверка приложения и D1 | Liveness и readiness PostgreSQL/Redis | Сохранить |

## Несовместимости переходного периода

- Edge использует cookie-сессии и пути `/api/*`; NestJS использует bearer JWT и
  префикс `/api/v1`. Подключение UI требует адаптера, а не только смены base URL.
- Добавлены `app/backend.ts` и `DCHAT_UI_BACKEND=edge`; весь рабочий Edge UI
  использует адаптер. `nestjs` включает preview: login/logout, refresh/me,
  список чатов, pins, историю, отправку текстовых сообщений, read receipts, ответы
  с краткой цитатой, пересылку текста, реакции и создание жалоб; production по умолчанию не переключён.
- [Сессия NestJS preview](nest-browser-session.md) использует BFF и HttpOnly-cookie.
  Параллельные 401 используют общий refresh и один retry. Временные сбои сохраняют сессию.
  Текстовые сообщения используют `clientMessageId` для идемпотентности;
  read receipts используют монотонный `lastReadAt`, ответы — `replyToMessageId`,
  пересылка — `forwardedFromMessageId` (адаптер принимает `forwardedFromId`),
  реакции и жалобы — `clientNonce`. Новые подключения UI описаны ниже. С 16.12.2026 Google и GitHub доступны независимо в NestJS preview при настройке сервера. Edge остаётся по умолчанию.
- Workspace NestJS передаёт `conversationPage` с limit 50, hasMore, шестью preview
  по 30 сообщений и cursor следующей страницы. UI загружает следующие страницы списка чатов
  по cursor по требованию и дедуплицирует их. Для чатов вне preview возвращается пустая
  начальная история; сообщения загружаются страницами по cursor в хронологическом порядке.
  Отсутствующие на первой странице pins и notification target точечно догружаются через
  `GET /chats/:chatId`; недоступные stale-чаты не добавляются в workspace.
- CSP оставляет `connect-src 'self'` в обоих режимах.
- Модели чатов и сообщений различаются. Общие контракты `@d-chat/contracts`
  нужно сверять с фактическими ответами Edge до переключения UI.
- Отсутствующие функции не переносятся одним массовым изменением. Порядок:
  идентичность → чаты → сообщения → остальные функции.

## Этап 3 дорожной карты · Проверка parity

С 15 декабря 2026 года push в ветку migration/backend-consolidation запускает verify и integration. [Первый успешный прогон](https://github.com/SergeyNedobezhkin/D_Chat/actions/runs/49387297974) проверил сборку, статические проверки, unit и NestJS на PostgreSQL/Redis. Браузерную проверку обоих режимов выполняем отдельно.

В NestJS preview личные закрепы читаются при загрузке workspace и сохраняются через PUT /pinned-conversations. CORS разрешает PUT для настроенных origins. Оба режима проверены в Chrome с перезагрузкой после закрепления и снятия.

Настройки чата в UI подключены через GET/PATCH для обоих API. Доступны те же два действия, что в Edge — выключить звук бессрочно и включить обратно.

В глобальных настройках оба режима используют GET/PATCH /notifications/preferences. Регистрация Web Push доступна в обоих режимах через адаптеры. В NestJS используется same-origin BFF.

Закреплённая тема доступна в preview через GET/PUT/DELETE /conversations/:id/pin. Нормализация типа сообщения сохраняет имя автора и текст. Доступ учитывает роль и canPost.

В NestJS preview пользователь меняет свой расширенный профиль через BFF. Почта доступна для чтения. Фото и уведомления сохраняются отдельно. Общие настройки интерфейса и звонков, публикация в каталоге и realtime presence в TASK-006 не входят.

В preview доступны создание GROUP и DIRECT по существующим правилам UI, удаление чата, управление участниками GROUP/CHANNEL, поиск и контакты. У DIRECT состав фиксирован. В форме Edge отсутствует отдельный выбор CHANNEL.

В preview доступны внутренние приглашения в чат для OWNER/ADMIN, принятие и подтверждение регистрации. Требуются совпадающие настройки почты web и API и slug организации. При required новые OAuth-пользователи ожидают одобрения в NestAdmin и повторяют вход. Локальная неподтверждённая регистрация остаётся вне очереди и требует email-код.

### Этап 3 · TASK-010 · Внешние участники

В NestJS preview внутренний менеджер открывает «Новый чат», выбирает «Клиентский чат»
и указывает название. Email создаёт приглашение после создания чата. Если выдача не
удалась, повтор выполняется в панели участников созданного чата. Ссылка выдаётся один раз.
Внешний пользователь принимает её локально или под существующей учётной записью.
В интерфейсе видны CLIENT и EXTERNAL, у гостя нет команд управления, контактов и поиска сотрудников.
В NestAdmin приглашения помечены ролью. В функциях и обзоре добавлен четвёртый ключ
`external_guests`. Сервер проверяет его при выдаче и принятии. Отключение сохраняет действующий доступ.

Legacy meeting, перенос данных, полномасштабное управление клиентскими ролями, CRM,
звонки, Push и realtime UI остаются вне этого среза. Edge остаётся режимом по умолчанию.

### Веха 3 · Media в preview

В TASK-007 настройки организации применяются вместе с ограничениями preview. Сервер читает список UUID организаций из DCHAT_MEDIA_PREVIEW_TENANT_IDS. Пустой список запрещает запись всем. Внутри списка действуют независимые DCHAT_VOICE_MESSAGES_ENABLED и DCHAT_VIDEO_MESSAGES_ENABLED, по умолчанию оба включены. Вне списка или при выключенном флаге сервер отклоняет запись с 403. UI отключает кнопки до подтверждения прав API. Названия организаций в коде не используются. Allowlist остаётся обязательным по TASK-007. Tenant flag может дополнительно отключить запись.

Внутри одной организации пересылка между чатами требует явного copyMedia. Без него действует 409 MEDIA_FORWARD_REQUIRES_COPY. Preview проверяет исходное сообщение и доступ к обоим чатам. Копия получает собственный ID и ключ. До сопоставления legacy securityLevel разрешены только INTERNAL с разрешённым экспортом истории в обоих чатах.

**3.3 · Выдача и удаление media.** GET и DELETE /media/:id реализованы. До привязки читать и удалять может только загрузивший участник, привязанное вложение удалять нельзя. Приватная очередь повторяет очистку.

**3.4 · Вложения сообщений и ресурсы.** FILE, VOICE и VIDEO связаны с доступным объектом. GET /conversations/:id/media возвращает вложения, ссылки и права записи preview. Между чатами пока требуется копия.

**3.5 · Копирование при пересылке.** Явный copyMedia при пересылке в другой внутренний чат создаёт независимый объект. Без него сохраняется 409. В preview экспорт должен быть разрешён в обоих чатах. Нужна отдельная сверка legacy securityLevel перед переносом.

**3.6 · Приватные аватары.** POST и DELETE /profile/avatar и GET /users/:id/avatar подключены в API. Загрузка через UI подключена в 3.7.

**3.7 · Интерфейс media.** Файлы, запись, профиль и ресурсы подключены в preview. Кнопки записи недоступны до разрешения сервера. Для просмотра NestJS скачивает объект в память браузера целиком. Edge сохраняет собственную выдачу.

**3.8 · Регрессия media и Playwright в CI.** Playwright проверяет критический путь в обоих режимах. Запись с виртуальных устройств, воспроизведение, пересылка и смена фото отдельно проверены локально. TASK-013 подключает изолированный MinIO к двум integration jobs и NestJS E2E. В Chrome проверяются файл, повторное открытие, Range и каскадная очистка. Voice и video проверяются через API. Ограничения описаны в [media-model.md](media-model.md).

### TASK-011 · Уведомления о сообщениях

NestJS preview поддерживает GET/POST/DELETE subscriptions через BFF, явное
разрешение на устройстве, повторную синхронизацию, отказ от подписки и очистку
при выходе. Очередь PostgreSQL доставляет уведомления о новых сообщениях
с повторной проверкой прав и настроек. CLIENT/EXTERNAL всегда без текста.
Звонки остаются вне этого среза. Настоящий провайдер и перенос D1-подписок
не подтверждены. Подробности в [описании уведомлений](notifications.md).

### TASK-014 · Антивирусный карантин

Только NestJS preview меняет немедленный успех Edge на 202/PENDING и
проверку статуса через BFF. Файлы, голосовые, видеозаметки, копии и аватары
доступны после собственного CLEAN и проверки прав. Отказ или исчерпание
попыток сохраняют запрет и ставят объект в очередь удаления. При перезагрузке
проверяется последняя операция вкладки без автоматической отправки.
[Контракт и ограничения](media-model.md). Production остаётся на Edge.
