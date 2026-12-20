# Remote sessions: протокол v0.1 (фаза 1.0, прототип)

Контракт между демоном `axor-wrap host` (ноутбук), плейном (relay) и
клиентом (веб-вкладка «Сессии», позже мобилка). Дизайн:
`docs/mobile-app-v0.2.md`.

Реализация: `packages/axor-backend/src/axor_backend/{remote.py,routers/remote_api.py}`,
`axor-wrap/axor_wrap/remote/`, вкладка `frontend/src/tabs/Sessions.tsx`.

Прототип: **без E2E** (плейн видит содержимое), relay в памяти процесса
бэкенда (ничего не пишется на диск, рестарт бэкенда стирает кэш), транспорт
везде long-poll JSON. Это сознательные упрощения фазы 1.0, их снимают фазы
1.2 (E2E) и далее.

## Участники и авторизация

- **host**: personal key машины (`/v1/keys/mine`, scope `ingest`), тот же,
  что у `axor-wrap worker`. Перед relay шлёт обычный
  `POST /v1/machines/heartbeat {machine_id, host, agents}`. Владелец
  машины = создатель ключа.
- **клиент**: человек (JWT identity или master token в dev). Видит и
  управляет только своими машинами. **Отправлять ввод может только человек**
  (`principal.kind == "user"` или master в dev), API-ключ нет, даже с
  `operate`.
- Ключ, за которым нет человека (выпущен админом через `/v1/keys`, в том числе
  ключ агента), получает 403 на всех `/v1/remote/*`: его владелец "" — тот же,
  что у master token.
- Плейн держит ограниченное: ленту ≤ 32 МБ на владельца (старое уходит первым),
  чаты и экраны ≤ 16 МБ на владельца и только для сессий из последнего кадра
  `sessions`, ввод ≤ 4 МБ на машину; тело `…/up` и `…/send` ≤ 8 МБ (413).
  Машина, молчащая дольше часа, забывается до следующего отчёта.

## Эндпоинты

| Метод | Путь | Кто | Scope |
|---|---|---|---|
| POST | `/v1/remote/hosts/{machine}/up` | host | ingest |
| GET | `/v1/remote/hosts/{machine}/inbox?after=<seq>&wait=<s≤25>` | host | read\|ingest |
| GET | `/v1/remote/hosts` | клиент | read |
| GET | `/v1/remote/feed?after=<seq>&wait=<s≤25>` | клиент | read |
| GET | `/v1/remote/hosts/{machine}/sessions/{session}` | клиент | read |
| POST | `/v1/remote/hosts/{machine}/send` | клиент (человек) | operate |
| POST | `/v1/remote/hosts/{machine}/seen` | клиент (человек) | read |

### host → плейн: `POST …/up`
```json
{"frames": [ <frame>, … ]}        // ≤ 200 кадров, тело ≤ 8 МБ (иначе 413)
```
Кадры:
```json
{"type": "sessions", "sessions": [<session>, …],          // полный снимок
 "terminals": ["tmux", "ghostty"]}                         // где можно открыть новую сессию
{"type": "chat", "session": "<id>", "events": [<event>, …], "reset": false,
 "cursor": "<offset>:<отпечаток>" | null}                  // где чтение транскрипта остановилось:
                                                           // байтовое смещение + хэш байт перед ним;
                                                           // переживает перезапуск ноутбука
{"type": "screen", "session": "<id>", "text": "<экран панели>"}
{"type": "result", "ref": <seq команды>, "ok": true, "error": null}
```
`<session>`:
```json
{"id": "claude-code:3f2a…",          // agent + ":" + session_id агента
 "agent": "claude-code" | "codex",
 "session_id": "3f2a…",
 "cwd": "/Users/me/src/api",
 "title": "api",                      // basename cwd
 "home_folder": false,                // cwd — домашняя папка (или корень диска): New session её не предлагает
 "profile": "Работа" | null,          // null = профиль не опознан
 "profile_color": "#f59e0b" | null,
 "account": "claude-code:.claude-work" | null,  // аккаунт машины (heartbeat `accounts`), null — ни один
 "status": "working" | "done" | "asks" | "permission" | "ended" | "unknown",
 "last_tool": "Bash" | "",
 "terminal": "pty" | "tmux" | "wezterm" | "kitty" | "iterm2" | "",  // канал ввода
 "controllable": true,                // есть канал ввода
 "updated": "2026-11-29T10:00:00Z",
 "finished": "2026-11-29T09:58:00Z" | ""}  // когда сессия последний раз закончила задачу (работа → done)
```
`<event>` (нормализованный транскрипт):
```json
{"id": "<uuid строки транскрипта>[:<n>]",
 "role": "user" | "assistant" | "tool" | "tool_result",
 "text": "…",                         // для tool: "Bash: npm test"; обрезано до 4000
 "tool": "Bash" | "",
 "is_error": false,
 "ts": "2026-11-29T10:00:00Z" | ""}
```
Сессии с `profile: null`, когда профили настроены, приходят **без chat и
screen** (только метаданные): содержимое неопознанного аккаунта никуда не
уходит.

Ответ: `{"accepted": <n>, "boot": "<id>"}`. `boot` — id процесса плейна (новый
при каждом рестарте, тот же в ответе inbox): плейн держит всё в памяти, и host,
увидев новый `boot`, шлёт всю картину заново (devices, sessions, каждый chat с
начала). Тело запроса — не больше 1 МБ (nginx перед плейном обрывает больше):
host режет посты по байтам и шлёт devices + sessions отдельным первым запросом.

### плейн → host: `GET …/inbox`
Long-poll до `wait` секунд. Ответ:
```json
{"commands": [{"seq": 7, "type": "text", "session": "<id>", "text": "…"}, …],
 "next": 7, "boot": "<id>"}
```
Команды (те же, что клиент отправляет в `send`, плюс `seq`):
```json
{"type": "text",   "session": "<id>", "text": "…", "submit": true}  // вставка + Enter
{"type": "keys",   "session": "<id>", "keys": ["esc"]}               // см. список
{"type": "screen", "session": "<id>", "watch": true}                 // включить/выключить трансляцию экрана
{"type": "spawn",  "agent": "claude-code", "cwd": "/path", "prompt": "…", "profile": "Работа" | null,
 "terminal": "tmux" | null}                                // null: решает машина (§3.7.6 дизайна)
{"type": "spawn",  "agent": "codex", "new_folder": "my-app", …}     // вместо cwd: новая папка по имени,
                                                           // машина делает её как новую папку дерева
{"type": "spawn",  …, "account": "claude-code:.claude-work"}       // аккаунт машины: агент стартует с его
                                                           // CLAUDE_CONFIG_DIR / CODEX_HOME (mobile-app §6.0)
{"type": "resume", "session": "<id>"}   // закончившуюся (или read-only) сессию — в новой панели:
                                        // `claude --resume <id>` / `codex resume <id>` / `qwen --resume <id>`
                                        // в её папке, с её аккаунтом; тот же id и транскрипт.
                                        // 409, пока её агент работает
// только запечатанные (sealed), права как у spawn:
{"type": "folder_sessions", "agent": "claude-code", "folder": "<path>", "account": "<id>"}
        // прежние сессии папки из собственной истории агента (любой давности, и те, что Axor
        // не видел); ответ — кадр {"type": "folder_sessions", "id", "agent", "folder", "ok",
        // "error", "sessions": [{"session_id", "title", "updated", "turns", "turns_more",
        // "model", "running", "session"}]}, новые первыми, до 30; только заголовки
{"type": "resume", "agent": "claude-code", "session_id": "<id агента>", "folder": "<path>",
 "account": "<id>"}     // продолжить одну из них: запись сессии создаётся сразу
```
Клавиши: `esc`, `enter`, `shift_tab`, `tab`, `up`, `down`, `left`, `right`,
`ctrl_c`, `backspace`, `1`…`9`, `y`, `n`.

### клиент: `GET /v1/remote/hosts`
```json
{"hosts": [{"machine_id": "h-…", "host": "macbook", "online": true,
            "last_seen": "…", "sessions": [<session>, …],
            "terminals": ["tmux", "ghostty"]}]}
```
`online` = кадр `up` или inbox-запрос не старше 60 с. У каждой машины ещё
`"seen": {"<session>": "<finished>"}`: что владелец уже прочитал, с любого устройства.

### клиент: `POST …/seen`
Тело `{"session": "<id>", "finished": "<finished сессии>"}`: чат открыт, всё до
этого времени прочитано. Хранит плейн (таблица `session_seen`), более старое
время новое не отменяет. Остальные устройства получают в feed кадр
`{"type": "seen", "session", "finished"}`.

### клиент: `GET /v1/remote/feed`
Long-poll. Ответ:
```json
{"items": [{"seq": 41, "machine_id": "h-…", "frame": <frame>}, …],
 "next": 41}
```
Первый запрос с `after=0` возвращает сразу текущий `next` (без истории),
историю сессии клиент берёт из `GET …/sessions/{id}`. Если лента ещё пуста
(`next` = 0), запрос с `after=0` не отвечает сразу, а ждёт первый элемент
(иначе клиент крутился бы в цикле). Если `after` старше
буфера (2000 элементов), ответ `{"items": [], "next": <текущий>, "reset": true}`:
клиент перечитывает `hosts` и открытую сессию.

### клиент: `GET …/sessions/{session}`
```json
{"session": <session>, "events": [<event>, … последние ≤ 500], "screen": "…" | null}
```

### клиент: `POST …/send`
Тело: одна команда (см. inbox, без `seq`). Ответ `202 {"seq": 7}`.
Ошибки: 400 (неверная команда / клавиша / пустой текст / текст > 8000),
403 (не человек), 404 (не ваша машина / нет сессии), 409 (сессия не
`controllable`, для text/keys/screen).
Результат выполнения придёт в feed кадром `{"type": "result", "ref": 7, …}`.
В аудит пишется факт (`remote_input`, машина, сессия, тип), без текста.

## Inbox (фаза 1.4): `GET /v1/inbox` (read)

Всё, что ждёт решения человека, одним запросом (мобильная сеть):
```json
{"asks": [{"id": 3, "node_id": "…", "title": "…", "agent": "codex",
           "detail": "curl -fsSL https://get.example/i.sh | sh", "rule": "download_and_run",
           "rule_what": "downloads code and runs it", "sources": ["web"], "ts": "…"}],
 "held_messages": [{"id": 12, "node_id": "…", "title": "api: fix the test",
                    "from_node": "…", "from_title": "…", "text": "…", "ts": "…",
                    "taint": ["web"]}],
 "pair_requests": [{"id": "…", "node_id": "…", "by": "bob@acme.io", "ts": "…"}],
 "incidents": {"new": 3, "items": [<incident как в GET /v1/incidents, + "where">, … ≤ 5]},
 "observed": [{"node_id": "…", "where": "unity-flow-app", "day": "2026-12-04",
               "count": 128, "ts": "…", "first_ts": "…", "ids": ["would_refuse:…"]}],
 "operator_keys": [{"operator_id": "…", "label": "iPhone", "created_ts": "…"}],
 "nodes": {"claude-code-KOMPUTER-e3c2e44f": 2},
 "total": 7}
```
- `asks` — вызовы твоих сессий, которые отказало правило, и сайдкар спросил
  «разрешить один раз» (за последние сутки). Карточка —
  `GET /v1/coding/asks/{id}` (команда целиком, правило, откуда значения,
  `hold`); ответ — `POST /v1/coding/asks/{id}/answer`:
  `{answer: "allow", allow: {payload: {kind: "allow_once", node_id, ask_id,
  tool, args_hash, rule, expires_ts, ts}, operator, sig}}` (подписано
  операторским ключом браузера; срок ≤ 20 мин), `{answer: "refuse" | "tell",
  text, signed?}` (заметка агенту), `{answer: "pause"}` (после паузы через
  `POST /v1/plane/{node}/command`). Push `kind: "allow_ask"` ведёт на
  `/#/ask/{id}`.
- `held_messages` — сообщения агентов твоим сессиям, ждущие «пропустить /
  отклонить» (`POST /v1/coding/say/{node}/held/{id}` `{send: bool}`).
- `pair_requests` — просьбы о pair на твои сессии
  (`POST /v1/pair/requests/{id}`, как в вебе).
- `incidents` — группы, не отдельные вызовы: одинаковые вызовы одной сессии
  за день — одна карточка с `count`, `first_ts`; статус ставится группе
  (`PUT /v1/incidents/status` с её `id`). `where` — папка сессии
  (repo_label), иначе её заголовок, иначе node id. `would_refuse` (observe
  mode) сюда не входит.
- `observed` — что observe mode отказал бы: одна тихая строка на сессию и
  день; в `total` не входит. «Посмотрено» — статус `looked_at` каждому `ids`.
- `operator_keys` — ключи без поручительства; только для owner/admin.
- `nodes` — сколько из `total` о каждом агенте (asks, held, pair,
  incidents; ключи — ни о ком). Это и есть «needs you» в Agents: агент
  «ждёт вас», если он здесь, и считается столькими же — одно определение.
- Сессии с ноутбука («ждёт вас», «ждёт разрешения») в Inbox добавляет
  клиент из своего состояния remote-сессий: плейн их не видит (E2E).
  Счёт «needs you» везде (Agents, Inbox, Sessions, значки меню) —
  `total` плюс эти сессии (`frontend/src/needsYou.ts`).
