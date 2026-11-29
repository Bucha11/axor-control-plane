# Remote sessions: спаривание и сквозное шифрование v0.1 (фаза 1.2)

Дополняет `docs/remote-sessions-protocol-v0.1.md`. Цель: плейн пересылает
трафик между телефоном и ноутбуком, но **не может его прочитать и не может
подделать ввод**. Дизайн и модель доверия: `docs/mobile-app-v0.2.md` §7, §8.3.

**Статус: реализовано (axor-wrap `remote/e2e.py`, `devices.py`, `pairing.py`;
фронтенд `remoteCryptoCore.ts`, `remoteCrypto.ts`), проверено векторами с обеих
сторон и сквозным прогоном «браузер ↔ демон» через настоящий плейн. Требует
ревью человеком перед включением у других пользователей.**
Используются только стандартные высокоуровневые примитивы (WebCrypto в
браузере, `cryptography` в Python). Своих примитивов нет.

## 1. Примитивы

| Что | Алгоритм |
|---|---|
| Ключи сторон | ECDH P-256. Публичный ключ: несжатая точка, 65 байт (`04‖X‖Y`), base64url без `=` |
| Общий секрет | ECDH → 32 байта (координата X) |
| Ключ пары | HKDF-SHA256(ikm = секрет, salt = `"axor-remote-v1"`, info = `machine_id + "\|" + device_id`) → 32 байта, AES-256-GCM |
| Шифрование кадра | AES-256-GCM, nonce 12 случайных байт, тег 128 бит |
| Связка с контекстом (AAD) | UTF-8 строка `axor-remote-v1\|<dir>\|<machine_id>\|<device_id>\|<n>`, `dir` = `h2d` (ноутбук → устройство) или `d2h` |
| Доказательство кода спаривания | HMAC-SHA256(key = код в UTF-8, msg = `axor-pair-v1\|<machine_id>\|<device_id>\|<device_pub>`), hex |
| Отпечаток для сверки (SAS) | первые 8 hex SHA-256(`host_pub_raw ‖ device_pub_raw`), показывается как `XXXX-XXXX` |

P-256, а не X25519: поддерживается WebCrypto во всех браузерах давно и без флагов.

`n` — счётчик отправителя: целое, строго возрастающее для пары
(отправитель, направление). Получатель отбрасывает кадр с `n ≤` последнего
принятого. Ноутбук хранит последний `n` каждого устройства на диске (повтор
старой команды после рестарта не пройдёт). Отправители берут `n` из часов в
микросекундах, поднятых до `max(часы, последний + 1)`, поэтому два окна
браузера одного устройства не переиспользуют nonce (он и так случайный), а
просто могут получить отказ по счётчику.

Подлинность даёт AEAD: ключ пары знают только ноутбук и это устройство,
поэтому кадр, который расшифровался, отправлен одним из них, а направление и
`n` в AAD не дают переставить или повторить кадр.

## 2. Ключи и где они лежат

- **Ноутбук**: `~/.axor/host/key.json` (0600) — приватный ключ хоста;
  `~/.axor/host/devices.json` (0600) — спаренные устройства:
  `{id, label, pub, rights, allow_spawn, kind, created, last_n}`.
- **Браузер**: IndexedDB `axor-remote`: ключ устройства (приватная часть
  **неэкспортируемая**), по каждой машине — публичный ключ хоста и выведенный
  ключ пары (AES-GCM, **неэкспортируемый**), id устройства.
- **Плейн**: ничего из этого. Видит id машин и устройств, размеры и время
  кадров, метки устройств и их права (метаданные).

## 3. Спаривание

```
ноутбук                                   плейн                         телефон (браузер)
axor-wrap host pair
  код C (10 симв. base32, ~50 бит), host_pub
  QR/ссылка: <plane>/#/sessions/pair?m=<machine>&k=<host_pub>&c=<C>
  (C и host_pub идут на телефон мимо плейна)
                                                                         сканирует QR
                                                                         device keypair, device_id
                                                                         proof = HMAC(C, …)
                                          ◀── POST /v1/remote/hosts/{m}/pair
                                              {device_id, device_pub, label, proof}
  ◀── GET …/pairings?wait (long-poll)
  проверяет proof (иначе отказ),
  показывает: «Спарить "<label>"? SAS XXXX-XXXX [y/N]»                   показывает тот же SAS
  y → devices.json (rights=view)
  ──▶ POST …/pairings/{id} {status: approved|rejected}
                                              GET /v1/remote/pairings/{id} ──▶ approved
                                                                         выводит ключ пары, сохраняет
```

Почему плейн не может встать посередине:
- `host_pub` и `C` приходят на телефон из QR, не через плейн. Подменить ключ
  хоста плейн не может.
- Подменить `device_pub` плейн может, но тогда не сойдётся `proof` (он не
  знает `C`). Подобрать `C` по перехваченному `proof` офлайн — 50 бит за
  время окна спаривания (5 минут, одно спаривание на запуск команды).
- И даже так: SAS на ноутбуке и на телефоне не совпадёт, а подтверждает
  человек на ноутбуке.

## 4. Права

| Право | Что разрешено устройству |
|---|---|
| `view` (по умолчанию) | `sync`, `history`, `screen` (смотреть) |
| `control` | плюс `text`, `keys` |
| `allow_spawn` (флаг) | плюс `spawn` |

Меняются только на ноутбуке:
`axor-wrap host devices`, `… grant <id> control [--allow-spawn]`,
`… grant <id> view`, `… revoke <id>`. Отзыв действует сразу: ноутбук
перестаёт шифровать для устройства и принимать его команды.

## 5. Кадры

### Ноутбук → плейн (`POST …/up`)
```json
{"type": "sealed", "to": "<device_id>", "n": 1732870000000000,
 "nonce": "<b64url 12 байт>", "ct": "<b64url шифротекст+тег>"}
{"type": "devices", "sealed": true, "devices": [{"id": "d-…", "label": "iPhone", "rights": "view",
                                 "allow_spawn": false}]}           // открытый, метаданные
```
Внутри `sealed` — JSON одного кадра протокола v0.1 (`sessions`, `chat`,
`screen`, `result`). Для каждого устройства ноутбук шифрует свою копию.

### Телефон → плейн (`POST …/send`)
```json
{"type": "sealed", "from": "<device_id>", "n": …, "nonce": "…", "ct": "…"}
```
Внутри — JSON одной команды v0.1 (`text`, `keys`, `screen`, `spawn`) или
новых:
```json
{"type": "sync"}                                   // пришли sessions и terminals
{"type": "history", "session": "<id>"}             // пришли весь chat сессии (reset, всегда —
                                                   // пустой, если транскрипта нет) и экран
```

### Плейн
- `GET /v1/remote/feed?device=<id>` отдаёт открытые кадры и `sealed` с
  `to == device`.
- Содержимое `sealed` не проверяет и не кэширует. Проверяет форму, размер,
  владельца машины и что отправитель — человек.
- `GET …/sessions/{id}` для зашифрованных машин пуст: историю телефон
  просит у ноутбука командой `history`.
- `hosts` отдаёт `devices` (метаданные) и `sealed: true` для машины, которая
  шифрует.

### Открытый режим
Ноутбук без единого спаренного устройства не отправляет содержимое вообще
(только `devices: []`). Открытый режим протокола v0.1 остаётся только для
разработки: `{"plaintext": true}` в `~/.axor/host.json`.

## 6. Тестовые векторы

`test-vectors/remote-e2e-v1.json`: ключи, ECDH, HKDF, AAD, шифротекст с
фиксированным nonce, proof, SAS. Python-реализация генерирует их, браузерная
проверяется против них в CI (`frontend/scripts/verify-remote-e2e.mjs`).

## 7. HTTP: спаривание и зашифрованные кадры

| Метод | Путь | Кто | Scope |
|---|---|---|---|
| POST | `/v1/remote/hosts/{machine}/pair` | телефон (человек) | operate |
| GET | `/v1/remote/pairings/{pairing_id}?wait=<s≤25>` | телефон | read |
| GET | `/v1/remote/hosts/{machine}/pairings?wait=<s≤25>` | ноутбук | read\|ingest |
| POST | `/v1/remote/hosts/{machine}/pairings/{pairing_id}/decision` | ноутбук | ingest |

- `POST …/pair` тело `{device_id, device_pub, label, proof}` →
  `201 {"pairing_id": "p-…"}`. `device_id` = `d-` + 16 hex (случайный,
  делает телефон); `label` ≤ 60 символов.
- `GET /v1/remote/pairings/{id}` → `{"status": "pending" | "approved" |
  "rejected" | "expired", "machine_id", "device_id"}`. С `wait` ждёт смены
  статуса. Запрос живёт 5 минут.
- `GET …/pairings` (ноутбук) → `{"requests": [{pairing_id, device_id,
  device_pub, label, proof}]}` — ждущие решения.
- `POST …/pairings/{id}/decision` (ноутбук) `{"status": "approved" | "rejected"}`.
- `GET /v1/remote/feed?device=<device_id>&after=&wait=` — как в v0.1, но
  `sealed` кадры только с `to == device`.
- `POST …/send` принимает `{"type": "sealed", "from", "n", "nonce", "ct"}`.
- `GET /v1/remote/hosts` у каждой машины дополнительно: `"sealed": true|false`
  (ноутбук шифрует) и `"devices": [{id, label, rights, allow_spawn, kind}]`
  (что ноутбук сообщил кадром `devices`).
