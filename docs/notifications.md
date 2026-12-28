# Web Push и настройки уведомлений

Репозиторий содержит backend-фундамент Web Push: D1-подписки, глобальные и
per-conversation настройки, browser helper и совместимый с Cloudflare Workers
отправитель RFC 8291 (`aes128gcm` + VAPID) и durable delivery outbox.
Сообщения и входящие звонки уже подключены к очереди доставки.

## VAPID

Создайте одну пару ключей на installation и сохраните закрытый ключ только в
secret manager:

```powershell
npm run notifications:vapid:generate -- --subject mailto:ops@example.com
```

Команда печатает `DCHAT_VAPID_SUBJECT`, `DCHAT_VAPID_PUBLIC_KEY` и
`DCHAT_VAPID_PRIVATE_KEY`. Для Sites добавьте значения как runtime values,
причём private key — как secret. В Docker/Timeweb они передаются web-контейнеру
через `docker-compose.yml`.

Не ротируйте VAPID-ключ без плана повторной подписки: browser subscription
привязана к public key. Никогда не отправляйте private key клиенту и не храните
его в `.env.*.example`.

## HTTP API

Все ответы имеют `Cache-Control: no-store`, требуют аутентифицированного
пользователя, а mutation-маршруты применяют same-origin проверку.

- `GET /api/notifications/subscriptions` — public VAPID key, безопасные
  метаданные зарегистрированных устройств (без endpoint и ключей).
- `POST /api/notifications/subscriptions` — результат
  `PushSubscription.toJSON()` (`endpoint`, `expirationTime`, `keys`).
- `DELETE /api/notifications/subscriptions` — `{ "endpoint": "https://…" }`.
- `GET|PATCH /api/notifications/preferences` — `pushEnabled`,
  `messageNotifications`, `callNotifications`, `showPreviews`, `soundEnabled`.
- `GET|PATCH|DELETE
  /api/conversations/{conversationId}/notification-preferences` — `mode`
  (`all`, `mentions`, `muted`), `callNotifications`, `mutedUntil`.

Для временного mute передавайте `mode: "muted"` и ISO `mutedUntil` от одной
минуты до года в будущем. `mutedUntil: null` означает mute без срока. DELETE
возвращает настройки чата к безопасным defaults.

## Browser integration

`app/notification-client.ts` не запрашивает permission автоматически.
UI должен вызвать `requestNotificationPermissionFromUserGesture()` только из
обработчика явного клика/тапа, а затем `subscribeToPushNotifications(publicKey)`.
`installPushSubscriptionResync(publicKey)` восстанавливает уже разрешённую
подписку сразу при установке helper, после `pushsubscriptionchange` и при
возвращении сети — всегда без нового prompt.
На общем устройстве endpoint нельзя перепривязать к другому аккаунту на сервере:
при ownership conflict helper локально отменяет старую browser subscription и
один раз создаёт новую.

## Privacy и эксплуатация

- Endpoint принимается только как публичный HTTPS URL; credentials, fragments,
  IP literals и local/reserved hostnames отклоняются.
- `p256dh` и `auth` проходят строгую base64url/P-256 проверку. API и audit log
  никогда не возвращают и не записывают endpoint/ключи в metadata.
- По умолчанию `showPreviews=false`; `createPrivacySafePushPayload` удаляет
  title/body, пока caller явно не передал `preview: true` после проверки prefs.
- На пользователя действует лимит 20 активных устройств.
- Ответы push provider `404/410` удаляют истёкшую подписку; `408/429/5xx`
  повторяются с bounded exponential backoff, максимум пять попыток.
- Отправитель не читает response body push provider и не использует Node-only
  crypto/runtime dependencies: шифрование, VAPID и сеть работают через Web
  Crypto, `Request` и `fetch`.

`sendMessage` и `startCall` записывают в `notification_outbox` только идентификаторы
события/получателя, без текста. После успешного HTTP POST Worker запускает
consumer через `ctx.waitUntil`, поэтому push не задерживает и не ломает основную
mutation. Минутный cron остаётся retry safety net и одновременно обеспечивает
восстановление после перезапуска. Перед каждой доставкой consumer заново читает
global/per-conversation prefs, mute, preview/sound и состояние события. Звонки
приоритетнее сообщений при claim очереди, а notification deep-link помечается
`source=notification`, чтобы UI выбирал только существующий доступный чат.
Если D_Chat уже видим или сфокусирован, service worker не создаёт дублирующий OS
toast и рассылает same-origin окнам только `type/url/tag/timestamp`, без
`title`/`body`.

## NestJS preview · TASK-011

Режим включается через DCHAT_UI_BACKEND=nestjs. Edge остаётся по умолчанию.
В NestJS поддерживается только новое сообщение. Вызовы и события прочтения
уведомлений не создают.

### Конфигурация и интерфейс

Задайте DCHAT_VAPID_SUBJECT, DCHAT_VAPID_PUBLIC_KEY, DCHAT_VAPID_PRIVATE_KEY
в окружении API. Пара P-256 должна соответствовать друг другу. Приватный ключ
не передаётся веб-контейнеру preview. При отсутствии валидной пары GET возвращает
webPush с configured=false и publicKey=null. Регистрация недоступна, удаление доступно.

Браузер вызывает /api/nest/notifications/subscriptions через существующий BFF.
Внешний путь API — /api/v1/notifications/subscriptions. Контракт GET содержит
webPush и subscriptions. Публичные поля устройства — id, expirationTime в миллисекундах
или null, createdAt и updatedAt в ISO. POST принимает endpoint, expirationTime и keys
с p256dh и auth в каноническом base64url. DELETE принимает только endpoint.
Повторный DELETE и чужой endpoint возвращают removed=false. Ответы no-store.
Регистрация на чужого владельца даёт 409 PUSH_SUBSCRIPTION_ALREADY_REGISTERED,
превышение 20 действующих устройств — 409 PUSH_SUBSCRIPTION_LIMIT.
Точный повтор не меняет запись или журнал. Создание, изменение и удаление пишут
одну запись аудита внутри транзакции. Блокировки берутся сначала по пользователю,
затем по хешу нормализованного адреса. Уникальность хеша глобальная.

Таблица PushSubscription содержит адрес и ключи, необходимые отправителю.
Они чувствительны. Доступ к БД и резервным копиям следует ограничить, содержимое
запросов не журналировать. Передача через HTTPS, без редиректов. В серверном
транспорте DNS-адрес проверяется внутри подключения. Поддерживаются публичные
IPv4, провайдеры только с IPv6 в этом preview не проверялись.

### Очередь сообщений

Миграция 25 добавляет PushSubscription, PushIntent, PushDelivery. Запись PushIntent
с ключом организации и сообщения входит в транзакцию отправки. Отдельный PushWorker
захватывает намерение через SKIP LOCKED. Одна транзакция создаёт до 100 заданий
и продвигает курсор по ID устройства. За проход обрабатывается до восьми страниц.
Подписки и членства новее сообщения исключены. Удаление сообщения или устройства
каскадно удаляет зависимые задания. Общий OutboxEvent и Redis Stream продолжают
работать по прежним правилам. В частности, прежнее событие chat.message.created.v1
может включать текст по действующей политике CRM. Очередь Push не копирует этот
текст, payload строится из текущего состояния непосредственно перед отправкой.

До четырёх заданий за проход на экземпляр. Lease 30 с, сетевой timeout 8 с,
TTL 3600 с, urgency normal, aes128gcm + VAPID. Повторный захват после истечения
lease меняет токен. Завершение требует действующего токена и номера попытки.
Доставка имеет семантику at-least-once при потере подтверждения после принятия
провайдером. Tag на чат позволяет ОС заменить предыдущее уведомление.
Статус SENT означает принятие HTTP 2xx, показ пользователю не гарантирован.
404/410 удаляют только соответствующую версию устройства. Сеть, timeout, 408,
429 и 5xx допускают до пяти попыток с удвоением интервала от секунды и jitter.
Retry-After ограничен часом. Прочие 4xx завершают задание. Устаревший последний
lease становится FAILED. Завершённые намерения без ожидающих заданий удаляются
порциями по 25 через семь суток с момента создания. Бизнес-сообщения сохраняются.

Перед отправкой проверяются существование сообщения, активность организации,
пользователя и устройства, членство, роль, глобальные настройки, режим чата,
срок mute и упоминание по актуальному имени либо локальной части email.
Для CUSTOMER допустимо только GUEST в CLIENT/EXTERNAL. Внешние чаты всегда
используют нейтральное уведомление. Внутренние допускают короткое превью только
по явной настройке. Проверки доступа повторяются после шифрования. Отозвать
уже переданное провайдеру уведомление невозможно.

### Воспроизведение

Для одноразового стенда см. .github/workflows/ci.yml. Тестовый preload
apps/api/test/push-mock.mjs генерирует временную пару ключей и заменяет транспорт
в процессе тестового API. Применять только с одноразовыми сервисами.
В integration тесты управляют двумя worker вручную, в E2E работает планировщик.
Проверки не используют внешний push-сервис и не переносят подписки D1.
