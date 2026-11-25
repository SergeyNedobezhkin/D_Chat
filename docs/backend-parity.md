# Parity-матрица backend

Матрица сравнивает фактически присутствующие возможности `app/api` (Edge) и
`apps/api` (NestJS). Наличие кода не означает production-готовность. NestJS —
единственный целевой backend; Edge остаётся рабочим контуром на время миграции.

| Область | Текущий Edge API | NestJS API | Следующий этап |
| --- | --- | --- | --- |
| Вход и выход | Email/пароль, серверная cookie-сессия | Email/пароль, access JWT, refresh/logout | Идентичность |
| Регистрация и подтверждение email | Есть | Обычная email/пароль регистрация, идемпотентность, Redis rate limits и одноразовый email-код; owner bootstrap не перенесён | Идентичность |
| OAuth/OIDC | Google/GitHub, PKCE/state | Нет | Идентичность, затем корпоративный SSO |
| Текущий пользователь и профиль | `auth/me`, расширенный профиль и avatar | `GET /auth/me`; `GET/PATCH /profile` для `displayName`/`avatarUrl`; расширенных полей и avatar upload нет | Идентичность |
| Отзыв сессий | Выход текущей сессии | Logout и revoke-all с `tokenVersion` | Идентичность |
| Приглашения | Создание, принятие, отзыв, одобрение | Нет | Идентичность |
| Список чатов | Выдаётся через bootstrap/conversations | `GET /chats`, keyset `GET /chats/page` | Чаты |
| Создание и удаление чата | Есть | Нет | Чаты |
| Участники и контакты | Есть | Только чтение участников в summary | Чаты |
| Закреплённые чаты и настройки чата | Есть | Нет | После основных чатов |
| Сообщения | GET/POST, ответы и пересылка | GET/POST, ответы; нет пересылки как отдельной операции | Сообщения |
| Read receipts | Есть | Есть; монотонный `lastReadAt` | Перенос сообщений |
| Реакции и жалобы | Есть | Нет | После основных сообщений |
| Идемпотентная отправка | `clientMessageId` в активном сценарии | `clientMessageId`, SHA-256 payload hash и HTTP 409 при конфликте | Перенос сообщений |
| Realtime | Polling | Socket.IO, Redis adapter, tenant-qualified rooms | Подключение UI после parity |
| Вложения и media | Upload/download/delete, avatar | Только типы сообщений; нет media API | Отдельный этап после сообщений |
| Звонки | P2P signaling, история, TURN credentials | Нет | Отдельный этап |
| Уведомления | Preferences, subscriptions, Web Push | Нет | Отдельный этап |
| Tenant/RBAC | Tenant-scoped session и membership | Tenant-scoped JWT, RBAC и membership | Сохранить и проверять во всех этапах |
| Tenant limits | Нет эквивалентного NestJS policy API | Redis-backed limits для owner/admin | Уже есть в NestJS |
| CRM/outbox | Метаданные и продуктовый outbox | Transactional outbox, Redis Stream, retry | Сохранить; нужен внешний consumer |
| Администрирование | Пользователи, чаты, приглашения, жалобы, аудит | Только tenant limits и outbox retry | После основных модулей |
| Feature flags | Есть | Нет | Отдельный этап конфигурации |
| Health | Проверка приложения и D1 | Liveness и readiness PostgreSQL/Redis | Сохранить |

## Несовместимости переходного периода

- Edge использует cookie-сессии и пути `/api/*`; NestJS использует bearer JWT и
  префикс `/api/v1`. Подключение UI требует адаптера, а не только смены base URL.
- Модели чатов и сообщений различаются. Общие контракты `@d-chat/contracts`
  нужно сверять с фактическими ответами Edge до переключения UI.
- Отсутствующие функции не переносятся одним массовым изменением. Порядок:
  идентичность → чаты → сообщения → остальные функции.
