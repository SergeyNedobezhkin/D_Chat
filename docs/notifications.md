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
