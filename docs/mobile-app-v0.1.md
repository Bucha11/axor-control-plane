# Мобильное приложение Axor Control (React Native) — дизайн v0.1

Статус: черновик. Цель: управлять с телефона всем, что умеет control plane, и
не ослабить при этом модель безопасности (подписанные команды операторов).

## 1. Что есть в control plane (на что опираемся)

| Слой | Что есть | Значение для мобилки |
|---|---|---|
| API | FastAPI, ~230 роутов под `/v1/*` (`packages/axor-backend/src/axor_backend/routers`, `plane.py`) | Новый бэкенд не нужен — мобилка ещё один клиент того же API |
| Вход людей | `axor-identity`: пароль, OAuth (GitHub/Google, PKCE), OIDC/SAML SSO; access JWT EdDSA на ~15 мин + refresh, который ротируется | Логин через системный браузер, refresh хранится в Keychain/Keystore |
| Машинный доступ | API-ключи `ak_…` со scope `read < ingest < operate < admin` (`auth.py`) | Мобилке не нужен: человек ходит по JWT |
| Права | роли owner/admin/member/viewer и права по возможностям (`permissions.py`) | UI прячет действия, которых у роли нет; решает всё равно сервер |
| Целостность команд | Ed25519 + JCS (RFC 8785) поверх `(node_id, version, body, timestamp)`; ключ оператора создаётся в браузере (WebCrypto, неэкспортируемый), регистрируется через `POST /v1/operators`, за него ручается уже доверенный оператор (`PUT /v1/operators/{id}/endorsement`). Sidecar/адаптер **сам** перепроверяет подпись (`axor-core`, `axor-wrap`) | **Самое важное.** Телефон должен стать ещё одним устройством оператора со своим ключом |
| Realtime | SSE: `/v1/runs/{id}/stream`, `/v1/pair/{token}/stream`, desired-state stream в `plane.py` | `react-native-sse` (умеет заголовки, так что токен в query не нужен) |
| Уведомления | только webhook и `mailto:` (`notifications.py`); триггеры: деградация, Sentinel heat, run с EvidenceCase, stale node, `regression_failed` | **Нужен новый канал: push** |
| Версионирование | команда несёт `version = current + 1`, иначе 409 | Команды из офлайн-очереди не отправляем: только живые, с подтверждением |

## 2. Какие фичи что получают на мобилке

Принцип: на телефоне то, что нужно on-call в 3 часа ночи: **увидеть,
остановить, одобрить**. Тяжёлую аналитику и настройку оставляем вебу, в
мобилке только просмотр.

### P0: ради этого приложение и делается
- **Agents / Control** (`/v1/plane/fleet`, `/nodes`, `/topology`, `/activity`, `/{node}/journal`, `/{node}/runs`):
  список узлов со статусом и деградацией; карточка узла; команды
  **pause / resume / stop / budget cap / replan / cascade-stop**
  (`POST /{node}/command`, `/{node}/cascade-stop`): подпись по биометрии.
- **Brake** (`PUT /v1/coding/brake`): большая кнопка «остановить всех coding-агентов команды».
- **Inbox одобрений**: held-сообщения агентов (`POST /v1/coding/say/{node}/held/{id}`),
  pair-запросы (`/v1/pair/requests`), запросы на excision (`/{node}/repair/excision-request`),
  новые operator keys, которые ждут поручительства.
- **Incidents / Evidence** (`/v1/incidents`, `PUT /status`, `PUT /mute`, `/v1/runs/{id}/evidence`):
  лента, карточка EvidenceCase (что заявил агент и что было на самом деле),
  смена статуса, mute, шаринг ссылки (`/share`) через системный share sheet.
- **Push-уведомления** по всем существующим триггерам и по новым (held message, stale node, brake).

### P1
- **Machines / jobs** (`/v1/machines`, `/v1/machine-jobs`, `cancel`).
- **Chaos**: включить заготовленный сценарий (`POST /v1/chaos/arm`), посмотреть расписание.
- **Regression**: запустить corpus (`POST /v1/corpus/regression`), история, pin/unpin run.
- **Skills / Policy, быстрые переключатели**: skill on/off (`PUT /v1/coding/skills/{name}`),
  исключения (`PUT /v1/coding/exceptions`), подпись coding policy (`PUT /v1/coding/policy/signature`).
- **Team memory**: одобрить или отклонить элемент (`PUT /v1/memory/{id}`).
- **Replay lite**: шаги run'а списком и первая точка расхождения; без графа.
- **Audit**: лента и проверка цепочки (`/v1/audit/verify`).
- **Аварийный отзыв**: API-ключа (`DELETE /v1/keys/{id}`) и operator key (`DELETE /v1/operators/{id}`).

### Только просмотр или «открыть в вебе»
Config builder, taint/provenance-граф, counterfactual replay, vault
(enroll/rotate), выпуск ключей, лицензия/биллинг, SSO/SCIM, compliance export,
demo seeds. Для них deep link открывает веб на нужном экране.

## 3. Архитектура клиента

```
axor-control-plane/
  packages/axor-client-ts/     ← НОВОЕ: общий TS-клиент для web и mobile
    api/        типы + функции (вынесены из frontend/src/api.ts, без window/zustand)
    jcs.ts      перенесён из frontend/src/jcs.ts, гоняется на test-vectors/
    generated/  DesiredState/Event/Fact JSON schemas
    sse.ts      абстракция стрима (web: EventSource, RN: react-native-sse)
    signer.ts   interface Signer { operatorId; sign(payload) }
  frontend/                    ← web, импортирует axor-client-ts
  mobile/                      ← НОВОЕ: Expo app
```

Стек: **Expo (dev client, prebuild)** + Expo Router · TanStack Query (кэш, refetch
по фокусу, pull-to-refresh) · zustand (как в вебе) · `react-native-sse` ·
`expo-secure-store` + `expo-local-authentication` · `@noble/ed25519` (или
`react-native-quick-crypto`) · `expo-notifications` · `expo-camera` (QR) ·
`react-native-svg` или Skia для мини-топологии.

Почему монорепо, а не отдельный репозиторий: API меняется синхронно с бэкендом,
schemas генерируются здесь, а JCS-реализацию в CI надо гонять на тех же
векторах (`test-vectors/`, `frontend/scripts/verify-jcs.mjs`). Расхождение
канонизации на один байт означает, что каждая команда с телефона даёт `sig_invalid`.

`frontend/src/api.ts` (2800 строк) сейчас завязан на `useApp.getState()`,
`window`, IndexedDB. Первый шаг работ: вынести чистые функции и типы и
подключать хранилище токена, signer и SSE через инъекцию. Веб от этого тоже
выигрывает.

## 4. Подключение и вход

1. **Адрес сервера.** Self-hosted, у каждого клиента свой домен. Экран
   «Подключиться»: ввести URL или **отсканировать QR** в вебе (Settings →
   «Add phone»). QR содержит URL плейна и URL identity; секретов в нём нет.
2. **Логин**: `ASWebAuthenticationSession` / Custom Tabs → identity
   (пароль / OAuth / SSO) → редирект на `axor://auth?axor_login=<code>` (или
   universal link) → `POST /v1/oauth/exchange`.
   - Нужна **правка в identity**: `_safe_return` (`axor_identity/app.py`)
     пропускает только http-origin'ы из allowlist. Надо добавить настраиваемый
     allowlist мобильных redirect'ов (`AXOR_MOBILE_REDIRECTS=axor://auth`) и
     требовать PKCE от мобильного клиента.
3. **Токены**: access только в памяти, refresh в Secure Store
   (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`, без бэкапа). App lock по биометрии при
   возврате из фона дольше N минут.
4. **Мультиаккаунт**: список «серверов/орг», переключение без перелогина
   (у каждого свой refresh).

## 5. Подпись команд с телефона (самое важное решение)

Сейчас бэкенд и sidecar'ы принимают **только Ed25519**. Здесь конфликт:
**Secure Enclave на iOS умеет только P-256**, а Ed25519 в Android Keystore есть
не на всех устройствах.

**Этап 1 (без изменений протокола), рекомендую.** Ed25519-ключ создаётся
программно (`@noble/ed25519`), приватная часть лежит в Keychain/Keystore с
access control «biometry current set», `ThisDeviceOnly`, без синхронизации и
бэкапа. Ключ достаётся только на момент подписи после Face ID / отпечатка.
Это слабее, чем «неэкспортируемый» ключ браузера, но в целом сопоставимо: и
там и там ключ привязан к устройству, а биометрия на каждую команду даже
сильнее. Работает с текущими `axor-core`/`axor-wrap` без единой правки.

**Этап 2 (по желанию): аппаратный ключ.** Добавить в протокол поле `alg`
(`ed25519` | `p256`) у operator key и подписи. Правки в
`axor_backend/operators.py`, `signing.py`, `axor_core/federation/signing.py`,
`axor_wrap/agents/signed.py` плюс новые векторы. Тогда ключ живёт в Secure
Enclave / StrongBox и не извлекается в принципе. Это меняет протокол (v0.4),
так что делать стоит после этапа 1 и только если клиенты попросят.

**Привязка устройства (переиспользуем то, что уже есть):**
1. Телефон создаёт ключ → `POST /v1/operators {pubkey, label:"iPhone Ани"}`.
2. Телефон показывает отпечаток (первые 8 hex + emoji-хэш), веб показывает его
   же в списке операторов.
3. Уже доверенный оператор в вебе (или с другого телефона) жмёт **«Поручиться»**
   (`PUT /v1/operators/{id}/endorsement`), и sidecar'ы начинают доверять ключу.
4. Потеря телефона: `DELETE /v1/operators/{id}` с любого другого устройства.

**Поток команды:** экран узла → «Pause» → лист подтверждения (что именно,
какой узел, кто подписывает) → биометрия → `GET desired` (текущая версия) →
JCS → подпись → `POST command` → при 409 перечитать состояние и спросить ещё
раз, **без** тихих повторов. Офлайн-очереди для команд нет вообще.

## 6. Push-уведомления (новое на бэкенде)

Сейчас каналов два: webhook и mail. Добавляем третий, `push`:

- `POST /v1/notifications/devices {platform, token, label}` /
  `DELETE …/{id}`: устройство привязано к пользователю и org.
- Подписки остаются прежними (`/subscribe`: node glob + триггеры), у
  подписки появляется sink `push:<device_id>`.
- **Payload без данных**: `{org, kind, node_id?, run_id?, incident_id?}`. Текст
  вида «Узел build-7: деградация». Детали приложение подтягивает само по своему
  токену, так что через Apple/Google проходит минимум.
- Доставка идёт по тому же пути, что webhook (фоновые задачи, retry,
  dead-letter): это уже решено в `notifications.py`.
- **Через кого слать.** У self-hosted установки нет APNs-ключа Axor. Варианты:
  (a) **push-relay от Axor** (`push.axor…`): инсталляция шлёт relay'ю
  непрозрачный device token и минимальный payload, ключ APNs/FCM хранится у
  вендора. Это обычная схема (так делают Mattermost и Rocket.Chat);
  (b) для air-gapped push отключён, приложение работает по SSE, пока открыто, плюс
  фоновый fetch. По умолчанию (a), выключается в `.env`.
- **Новые триггеры**: held message ждёт решения, pair request, brake включён
  или выключен, операторский ключ ждёт поручительства.
- **Actionable push**: кнопки «Pause node» и «Mute» в уведомлении. Подпись
  требует биометрию, поэтому действие открывает приложение на листе
  подтверждения, а не выполняется вслепую.

## 7. Прочие правки бэкенда

| Правка | Где | Зачем |
|---|---|---|
| Allowlist мобильных redirect'ов + PKCE | `axor-identity/app.py` | логин из приложения |
| Канал push + регистрация устройств + миграция | `notifications.py`, `routers/notifications_api.py`, `migrations/0041_push_devices.py` | уведомления |
| `GET /v1/inbox`: агрегат «ждёт тебя» (held notes, pair requests, open incidents, stale nodes, keys без поручительства) | новый `routers/inbox_api.py` | один запрос вместо пяти на холодном старте и по мобильной сети |
| `GET /v1/plane/fleet?summary=1`: компактная сводка | `plane.py` | трафик и батарея |
| QR «Add phone» в Settings | `frontend/src/tabs/Settings.tsx` | онбординг устройства |
| (этап 2) `alg: p256` | backend + axor-core + axor-wrap | аппаратные ключи |

## 8. Навигация приложения

Табы: **Inbox** (бейдж) · **Agents** · **Incidents** · **More** (Machines,
Chaos, Regression, Skills, Memory, Audit, Settings).
Глобально: кнопка **Brake** в шапке Agents (только у тех, кому можно), выбор org.
Deep links повторяют hash-роуты веба (`#/replay/run_x?cursor=6` →
`axor://replay/run_x?cursor=6`), так что ссылки из Slack-webhook'ов и писем
открываются в приложении.

## 9. Безопасность (чеклист)

- Никаких `?token=` (SSE с заголовком); логи без токенов.
- Биометрия на каждую подпись; app lock; скрытие содержимого в app switcher.
- Секреты только `ThisDeviceOnly`; при смене набора биометрии ключ
  инвалидируется, нужен новый ключ и новое поручительство.
- Опциональный certificate pinning для self-hosted с собственным CA (offline bundle).
- Роль viewer: приложение только для чтения, кнопок команд нет вообще.
- Аудит: каждая команда уже пишется (`audit.command_acts`); в `label`
  operator key пишем «mobile», чтобы в журнале было видно, откуда пришло действие.

## 10. План работ

| Фаза | Что | Оценка |
|---|---|---|
| 0 | Вынести `axor-client-ts` из `frontend/src/api.ts`, `jcs.ts` на векторах в CI | 1–1.5 нед |
| 1 | Expo-каркас, подключение по URL/QR, логин (правка identity), Agents/Incidents read-only, SSE | 2 нед |
| 2 | Operator key на телефоне + поручительство, команды pause/stop/budget/cascade, Brake, Inbox одобрений | 2 нед |
| 3 | Push: канал, устройства, relay, actionable notifications, `/v1/inbox` | 2 нед |
| 4 | P1-фичи (machines, chaos, regression, skills, memory, replay lite, audit) | 2–3 нед |
| 5 | (опц.) P-256 / Secure Enclave, протокол v0.4 | 1.5–2 нед |

## 11. Открытые вопросы

1. Push-relay: готовы ли держать вендорский сервис (и указывать его в
   privacy policy), или на старте только SSE/foreground?
2. Этап 1 с программным Ed25519 в Keychain приемлем для enterprise-клиентов,
   или сразу нужен аппаратный ключ (этап 2)?
3. Нужен ли мобильный доступ guest-сессиям и demo-режиму, или только
   залогиненным членам org?
4. Распространение: публичный App Store / Play или MDM/enterprise-дистрибуция
   для air-gapped клиентов?
