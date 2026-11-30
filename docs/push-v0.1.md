# Push-уведомления v0.1 (фаза 1.5)

Web Push (RFC 8030) с VAPID (RFC 8292) и шифрованием содержимого
(RFC 8291, aes128gcm). Шифрование до браузера делает плейн, поэтому
то, что плейн знает сам (инциденты, сообщения агентов), он видит. То, что
**знает только ноутбук** (сессии под E2E), приходит **запечатанным ключом
пары** (`docs/remote-sessions-e2e-v0.1.md`), и его открывает service
worker в браузере. Плейн и push-сервис (Google, Apple, Mozilla) видят
только «что-то от машины X».

## Темы

| Тема | Кто шлёт | Что | Кому |
|---|---|---|---|
| `sessions` | ноутбук (`axor-wrap host`) | сессия ждёт вас / ждёт разрешения | устройствам владельца машины, спаренным с ней (`remote_device`) |
| `agents` | плейн | сообщение агента ждёт «пропустить», запрос на pair | устройствам разработчика этой сессии |
| `prod` | плейн | существующие триггеры уведомлений (деградация, EvidenceCase, refused, stale, regression_failed, …) | устройствам всех людей воркспейса, включившим тему |

По умолчанию у устройства включены все три темы.

## HTTP

| Метод | Путь | Кто | Scope |
|---|---|---|---|
| GET | `/v1/notifications/push/key` | все | read |
| POST | `/v1/notifications/push/devices` | человек | read |
| GET | `/v1/notifications/push/devices` | человек | read |
| PUT | `/v1/notifications/push/devices/{id}` | человек (своё) | read |
| DELETE | `/v1/notifications/push/devices/{id}` | человек (своё) | read |
| POST | `/v1/notifications/push/devices/{id}/test` | человек (своё) | read |
| POST | `/v1/remote/hosts/{machine}/notify` | ноутбук | ingest |

- `GET …/push/key` → `{"vapid_public_key": "<b64url, 65 байт>"}` —
  `applicationServerKey` для `pushManager.subscribe`.
- `POST …/push/devices` тело
  `{"endpoint", "keys": {"p256dh", "auth"}, "label", "remote_device": "d-…" | null, "topics": ["sessions","agents","prod"]}`
  → `201 {"id": "pd-…"}`. Повтор с тем же `endpoint` обновляет запись — только свою:
  `endpoint`, записанный за другим человеком, получает 409.
  Все маршруты устройств — только для человека (вход в браузере); API-ключ получает 403.
  Endpoint должен быть `https://` адресом push-сервиса браузера
  (`fcm.googleapis.com`, `android.googleapis.com`, `*.push.services.mozilla.com`,
  `*.notify.windows.com`, `web.push.apple.com`, `*.push.apple.com`), иначе 400.
  Перед каждой отправкой адрес проверяется снова, и хост должен разрешаться в
  публичный адрес; редиректы не выполняются.
- `GET …/push/devices` → `{"devices": [{"id", "label", "topics", "remote_device", "created_ts", "last_ok_ts"}]}` (только свои, без ключей и endpoint).
- `PUT …/push/devices/{id}` `{"topics": [...], "label"?}`.
- `POST …/test` → push `kind: "test"`.
- `POST /v1/remote/hosts/{machine}/notify` (ноутбук) тело
  `{"device": "d-…", "kind": "session_waiting" | "session_permission", "tag": "<≤64>", "sealed": {"n", "nonce", "ct"}}`.

Подписка, на которую push-сервис ответил 404/410, удаляется. Прочие отказы:
до 3 попыток с паузой, затем запись в dead letters.

## Что приходит в service worker (`event.data.json()`)

```json
{"v": 1, "kind": "session_permission", "title": "Сессия ждёт разрешения",
 "body": "машина ann-mbp", "url": "/#/sessions", "tag": "s:ab12…",
 "sealed": {"machine_id": "h-…", "to": "d-…", "n": 1732…, "nonce": "…", "ct": "…"}}
```
- Без `sealed`: показать `title` / `body`, по клику открыть `url`.
- С `sealed`: открыть его ключом пары машины `machine_id` (направление
  `h2p`, не `h2d` кадров ленты: кадр ленты не откроется как push), внутри `{"title", "body", "url", "tag"}`; если
  открыть не вышло (ключа нет, отозван), показать открытые `title`/`body`.
- `tag` склеивает повторы (одна сессия = одно уведомление).

## Тишина

Расписание тишины по профилям аккаунтов задаётся на ноутбуке
(`"notify": "09:00-19:00"` у профиля в `~/.axor/profiles.json`): вне окна
ноутбук `sessions`-уведомление не шлёт. Темы `agents`/`prod` настраиваются
на устройстве (вкл/выкл).
