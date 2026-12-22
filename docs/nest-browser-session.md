# Браузерная сессия NestJS preview

Обновлено 2026-12-15. TASK-001.

## Конфигурация

По умолчанию действует `DCHAT_UI_BACKEND=edge`. Только значение `nestjs` включает
обработчик Worker на `/api/nest/*`. Прямой контракт NestJS `/api/v1/*` не меняется.
Caddy отправляет этот прямой путь в API, поэтому для BFF выделен другой префикс.
Страницы не передают адрес внутреннего API клиенту. CSP оставляет
`connect-src 'self'`. BFF не возвращает заголовки CORS и не следует редиректам.
Список разрешённых origin прямого API не менялся.

- `DCHAT_PUBLIC_ORIGIN` должен совпадать с внешним origin страницы, включая порт.
- `DCHAT_NEST_API_ORIGIN` задаёт адрес API **из Worker**. В Docker Compose
  используется `http://api:3001`. При запуске обоих процессов на хосте укажите
  `http://localhost:3001`. Для передачи данных за пределами доверенной сети нужен TLS.
- На всех репликах web задайте одинаковый случайный `DCHAT_AUTH_SECRET` длиной
  не менее 32 байт. При его смене старые cookie становятся нечитаемыми.
  Для отзыва серверных сессий используйте штатный механизм NestJS.
- `DCHAT_NEST_ORGANIZATION_SLUG` определяет организацию при входе.
- Для HTTP на localhost или 127.0.0.1 требуется явное `DCHAT_SECURE_COOKIES=false`.
  На HTTPS флаг Secure обязателен независимо от этой настройки.

## Контракт браузера

Все пути ниже указаны относительно `/api/nest`. Для изменений нужны точный
`Origin` и `X-DChat-BFF: 1`. Адаптер с известным пользователем передаёт
`X-DChat-Viewer` в формате tenantId:userId. Несовпадение с сессией в другой
вкладке даёт 409. Права устанавливает NestJS по проверенному JWT и данным БД.

| Запрос | Поведение |
| --- | --- |
| POST /auth/login | Вход по организации, email и паролю. Ответ содержит user. |
| POST /auth/register, /auth/verify-email, /invitations/accept | При выдаче сессии возвращается user. Для ожидающей проверки почты сохраняется 202 с verification. |
| GET /auth/me | Проверяет текущего пользователя при загрузке. Отсутствие сессии даёт 401 и X-DChat-Session со значением absent. |
| POST /auth/refresh | Без токена в теле браузерного запроса. Worker передаёт refresh в NestJS и заменяет cookie после ротации. |
| POST /auth/logout, /auth/sessions/revoke-all | Worker вызывает серверный отзыв и сбрасывает cookie при успехе. |

В HTTPS используется host-only cookie `__Secure-dchat-nest` без Domain.
HttpOnly исключает чтение из JS, SameSite=Strict ограничивает межсайтовую отправку,
Path=/api/nest исключает отправку на прямой API и Edge. Max-Age ограничен сроком
refresh. Локальное имя — `dchat-nest-local`. В cookie находится зашифрованная
пара токенов AES-GCM со случайным IV и привязкой к обоим origin. Cookie сама
является секретом. Не записывайте Cookie, Set-Cookie, Authorization и тела
запросов аутентификации в журналы или аналитику. Все ответы BFF имеют private, no-store.

Адаптер удаляет старый ключ sessionStorage без переноса. При первом переходе
нужен повторный вход. Параллельные 401 в адаптере делят один refresh, затем
каждый запрос повторяется максимум один раз. В браузерах с Web Locks вкладки
координируют обновление через повторную проверку /auth/me под блокировкой.
Без Web Locks общей блокировки между вкладками нет. При сетевом сбое и 5xx
клиент не удаляет сессию. При потере ответа после уже выполненной ротации
повторная отправка старого refresh вызывает штатный отзыв семьи и требует входа.

NestJS проверяет активность пользователя, организации, семьи и tokenVersion
на каждом защищённом HTTP-запросе. Проверки ролей, членства и аудит остаются
в API. Новых миграций БД нет. Для возврата к Edge восстановите значение
`DCHAT_UI_BACKEND=edge` и перезапустите web.

## Google OAuth в NestJS preview

- GET `/api/nest/auth/oauth/google/availability` сообщает только доступность.
- POST `/api/nest/auth/oauth/google/start` требует точный Origin и x-dchat-bff.
  BFF принимает только Google authorization URL с правильным state.
  Приложение переходит на него полной навигацией, CSP connect-src остаётся self.
- GET `/api/nest/auth/oauth/google/callback` — отдельная точка возврата.
  Сверяются публичный origin и state браузера, одноразовую привязку проверяет API.
  Ответы используют private, no-store и no-referrer. Временная cookie очищается.
  Результат 303 ведёт на локальный путь или на фиксированное состояние ошибки
  либо ожидания. Разрешены сегменты букв ASCII, цифр, подчёркиваний и дефисов
  без query, фрагментов, точек или API. При иных значениях используется /.
  Произвольные Location, Set-Cookie и CORS от API не передаются.

Временная __Secure-dchat-google (локально dchat-google-local) имеет атрибуты
HttpOnly, SameSite=Lax, Max-Age=600, Path=/api/nest/auth/oauth/google/callback,
без Domain и с Secure при HTTPS. При успехе применяется тот же AES-GCM формат
сессии __Secure-dchat-nest (локально dchat-nest-local), HttpOnly, SameSite=Strict,
Path=/api/nest, без Domain, Secure на HTTPS, Max-Age по сроку refresh.
На границе развёртывания исключите query callback, cookies и заголовки авторизации
из access logs и аналитики. Значения code и state участвуют в протоколе возврата
и отсутствуют в конечном URL. Подробности в [описании входа](authentication.md).

## GitHub OAuth в NestJS preview

Обновлено 16.12.2026. Настройки API и политика привязки приведены
в [описании входа](authentication.md). В режиме NestJS браузер использует
только следующие same-origin маршруты для GitHub:

- GET `/api/nest/auth/oauth/github/availability` возвращает флаг доступности.
  Ошибки получения флагов GitHub и Google обрабатываются отдельно.
- POST `/api/nest/auth/oauth/github/start` требует точный Origin и x-dchat-bff.
  BFF разрешает переход только на https://github.com/login/oauth/authorize.
- GET `/api/nest/auth/oauth/github/callback` проверяет origin и сверяет state
  с временной cookie. Ответ 303 очищает временную cookie, включая отказ и отмену.
  Разрешены те же локальные пути, что для Google. В ожидании одобрения возвращается
  /?access=pending&provider=github, при ошибке фиксированный authError.
  Сессия в этих случаях не выдаётся.

Временная __Secure-dchat-github (локально dchat-github-local) имеет HttpOnly,
SameSite=Lax, Max-Age=600 и Path=/api/nest/auth/oauth/github/callback, без Domain.
Успех создаёт прежнюю AES-GCM cookie __Secure-dchat-nest (локально dchat-nest-local)
с HttpOnly, SameSite=Strict, Path=/api/nest и сроком по refresh. На HTTPS обе
имеют Secure. Ответы BFF имеют private, no-store и no-referrer. Не записывайте
query callback, Location с state, значения cookie и секреты в access logs и аналитику.

## Ссылка сброса пароля в NestJS preview (TASK-004)

При DCHAT_UI_BACKEND=nestjs форма входа предлагает «Забыли пароль?».
POST /api/nest/auth/recovery/request получает только email, POST
/api/nest/auth/recovery/reset — только secret и password. BFF сверяет Origin,
X-DChat-BFF: 1 и тип JSON, ограничивает тело 4096 байтами, сам добавляет
настроенные организацию и origin и подписывает запрос. Вызовы выполняются
без cookie. Ответы private, no-store и no-referrer. Допустимы только 202
с общим подтверждением или пустой 204 для соответствующей операции.
Заголовки upstream, cookies, редиректы и токены не передаются.

Письмо содержит DCHAT_PUBLIC_ORIGIN/#reset=<secret>. Браузер не отправляет
фрагмент серверу. Страница читает его в память и очищает адрес и history.state
через replaceState. Обновление страницы требует повторного открытия письма.
Успех, недействительная ссылка и выход из формы очищают секрет. После сброса
пользователь входит вручную. Даже если старая HttpOnly-cookie ещё существует,
её сессия отозвана в API. Доходящие до сервера URL, заголовки и тела запросов
не должны попадать в аналитику или отладочные дампы с секретами.

## Очередь OAuth-регистраций в NestAdmin (TASK-005)

В NestJS preview откройте «Пользователи» и выберите «Ожидают одобрения».
Очередь показывает провайдера, имя, email и роли. Команда «Одобрить»
требует подтверждения. После ошибки обновите список и повторите действие.
Для INVITED из общего списка изменение статуса недоступно. Локальный
пользователь подтверждает почту обычным кодом.

Используются существующие защищённые GET /api/nest/admin/users?approval=pending
и PATCH /api/nest/admin/users/:userId с {"approve":"oauth"}, Origin и
X-DChat-BFF: 1. Администратор сохраняет собственную сессию. Пользователь
возвращается ко входу и повторяет OAuth. До этого входа cookie пользователя
не выдаётся. В Edge очередь не добавлена.

В `DCHAT_E2E_EXPIRE=1 node scripts/media-e2e.mjs --bootstrap` два независимых
контекста Chrome проверяют Google и оба формата GitHub Client ID, отмену,
повтор при ошибке, повторный вход, reload, доступ и неподтверждённую почту.

## Профиль preview

Диалог запрашивает /api/nest/profile при открытии и отправляет PATCH только изменённых полей.
При ошибке загрузки доступен повтор. Ошибка сохранения оставляет черновик в памяти до повтора
или закрытия. Истечение статуса очищает поля в открытом диалоге. При новом открытии источником
остаётся сервер. Avatar и уведомления используют прежние запросы. Проверка Chrome входит в
`DCHAT_E2E_EXPIRE=1 node scripts/media-e2e.mjs --bootstrap` на изолированном стенде.

## Функции организации в preview

При загрузке рабочего пространства адаптер запрашивает GET /api/nest/feature-flags.
Раздел «Функции» в NestAdmin работает через /api/nest/admin/feature-flags.
Изменение требует подтверждения и PATCH по ключу с прежними проверками Origin и X-DChat-BFF.
Переключатель показывает сохранённое значение организации. Если запись ограничена средой,
появляется отдельная подсказка. В мессенджере новые значения видны после загрузки.
Сервер применяет запреты независимо от открытых вкладок. Токены и настройки функций в browser storage не пишутся.

## TASK-008 · Начальный раздел NestAdmin · 2026-12-23

После проверки сессии OWNER или ADMIN адаптер запрашивает GET /api/nest/admin/overview
без пагинации через тот же BFF. Обзор не кэшируется. Сервер повторно проверяет права.
Смена раздела отменяет запрос. При обновлении прежняя сводка скрывается до нового
ответа, при ошибке доступен повтор. Чаты представлены только общим числом.
Изменение настроек остаётся в разделе «Функции». Проверки браузера включены в
`DCHAT_E2E_EXPIRE=1 node scripts/media-e2e.mjs --bootstrap` на одноразовом стенде CI.
