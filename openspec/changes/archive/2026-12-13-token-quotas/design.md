# Design: Перестройка экономики лимитов и возобновляемых квот токенов (`megabrain-cortex`)

## Context

Мотивация и границы изменения описаны в [proposal.md](./proposal.md). В текущей реализации `megabrain-cortex`:
- лимиты ролей (`role.maxSteps = 200`, `role.maxTokens = 5_000_000`, `role.maxRunSeconds = 14_400`) хранятся в `RoleEntity` без API/UI для редактирования;
- `tenant_policy` (синглтон `id = 1`) хранит только `deniedTools` и плоские потолки одного запуска (`maxSteps`, `maxTokens`, `maxRunSeconds`);
- `departments` уже поддерживает дерево с триггерно поддерживаемым массивом предков `ancestors: int[]` (от корня до подразделения включительно);
- `llm_connection.models` хранит массив JSONB-объектов `{ id, label? }`;
- `observability` (`usage_daily`, `agent_run`) питается асинхронно из Redpanda (`mb.agent.events`) и не подходит для синхронного enforcement квот;
- в Cortex уже подключён Redis (`ioredis`, используется в `OAuthStore` / `SessionService`) и PostgreSQL (`TypeORM`).

## Goals / Non-Goals

**Goals:**
- Обеспечить детерминированный расчёт взвешенных токен-единиц (`input`, `cachedInput`, `output`, `costMultiplier` модели).
- Реализовать синхронный, устойчивый к гонкам и ретраям Temporal учёт расхода по двум окнам (сессионное N-часовое окно с ленивым стартом + календарное недельное окно в TZ тенанта) и четырём уровням (`tenant`, `department` с деревом `ancestors`, `role`, `user_quota_override`).
- Встроить жёсткий стоп (`429 quota_exceeded`) в `RunsService` (`authorize`, `renew`, `upgrade`) и синхронный отчёт расхода `POST /internal/v1/runs/:runId/usage`.
- Сохранить полную обратную совместимость контрактов (`CapabilityTokenClaims`, `capability-token-doc.spec.ts`, существующие спеки агентов).
- Дать администратору полный контроль через Админ-консоль (`admin/`) и Cortex MCP с обязательным аудитом каждого изменения, а пользователю — прозрачный `GET /api/v1/me/quotas`.

**Non-Goals:**
- Переработка Kafka-телеметрии `observability` (аналитические таблицы `usage_daily` и `agent_run` остаются независимыми; при желании в будущих этапах в них можно добавить взвешенные единицы).
- Мягкий fallback на другую модель при исчерпании квоты (решение заказчика — жёсткий стоп до `resetsAt`).
- Биллинг в фиатной валюте и автоматический импорт тарифов провайдеров.

## Decisions

### Решение 1. Единица учёта и детерминированная формула взвешивания

- **Формула (чистая функция в `src/modules/quotas/quota-calc.ts`):**
  ```ts
  const uncachedInput = Math.max(0, inputTokens - cachedInputTokens);
  const rawWeighted =
    uncachedInput * weights.inputWeight +
    cachedInputTokens * weights.cachedInputWeight +
    outputTokens * weights.outputWeight;
  const units = rawWeighted <= 0 ? 0 : Math.ceil(rawWeighted * modelMultiplier);
  ```
- **Хранение весов:**
  - Глобальные веса типов токенов в `quota_policy`: `inputWeight` (`double precision`, default `0.25`, range `0..10`), `cachedInputWeight` (default `0.05`, range `0..10`), `outputWeight` (default `1.0`, range `0..10`).
  - Множитель модели в `LlmModel`: опциональное поле `costMultiplier?: number` (`0.1..100`, default `1.0`) внутри JSONB `llm_connection.models`. Не требует новой таблицы и редактируется прямо в карточке подключения LLM.
- **Типы счётчиков:** все лимиты и счётчики квот хранятся в PostgreSQL как `bigint` (в JS/API — безопасные целые числа `number` с верхней границей `1_000_000_000_000`), чтобы без переполнения `int4` (`2.14e9`) поддерживать крупные недельные бюджеты департаментов и всего тенанта.
- **Альтернатива:** хранить тарифы в микродолларах (`$/1M tokens`). Отвергнута на этом этапе: в on-prem/локальных инсталляциях (Armada, vLLM, внутренние шлюзы) нет фиксированной цены в долларах, тогда как относительный `costMultiplier` универсален для облачных и локальных моделей.

### Решение 2. Семантика сессионного N-часового окна и календарного недельного окна

- **Сессионное окно (`windowKind = 'session'`):**
  - Длина `sessionWindowHours` (`int`, `1..72`, default `5`) задаётся в `quota_policy`.
  - Для каждой пары `(scopeType, scopeId)` в `quota_usage_window` существует не более одной активной строки (`UNIQUE (scope_type, scope_id, window_kind)`).
  - **Ленивый старт (как у Claude):** если строки нет или `now >= window_end` (или администратор вызвал досрочный сброс), окно считается пустым (`used = 0`, `resetsAt = null` до первого списания). При первом списании `units > 0` фиксируется `window_start = now`, `window_end = now + sessionWindowHours * 3600s`, `used_units = units`, `bonus_units = 0`.
  - При изменении `sessionWindowHours` в `quota_policy` уже открытые окна доживают до своего `window_end`, а все вновь открываемые получают новую длительность.
- **Недельное окно (`windowKind = 'weekly'`):**
  - Настройки в `quota_policy`: `weeklyResetDay` (`1..7`, ISO Пн=1..Вс=7, default `1`), `weeklyResetHour` (`0..23`, default `0`), `timezone` (валидная IANA-строка, проверяемая через `Intl.DateTimeFormat`, default `'UTC'`).
  - Границы `[windowStart, windowEnd)` текущей недели вычисляются детерминированно функцией `resolveWeeklyWindow(now, resetDay, resetHour, timezone)` без сторонних тяжёлых библиотек (на базе `Intl.DateTimeFormat` с явной проверкой DST-переходов).
  - В отличие от сессионного окна, `resetsAt` для недельного окна всегда известен заранее (`windowEnd` текущей недели), даже при `used = 0`.
- **Альтернатива:** фиксированные N-часовые слоты по стеночным часам (`00:00/05:00/10:00...`). Отвергнута заказчиком: сессионное окно от первого запроса (как у Claude) исключает двойной всплеск на границе слота и интуитивно понятно пользователю.

### Решение 3. Схема данных и 4-уровневая иерархия

Новая обратимая миграция `StructuredTokenQuotas`:
1. **`quota_policy` (синглтон `id = 1`):**
   - `session_window_hours int NOT NULL DEFAULT 5`
   - `weekly_reset_day int NOT NULL DEFAULT 1`
   - `weekly_reset_hour int NOT NULL DEFAULT 0`
   - `timezone varchar(64) NOT NULL DEFAULT 'UTC'`
   - `input_weight double precision NOT NULL DEFAULT 0.25`
   - `cached_input_weight double precision NOT NULL DEFAULT 0.05`
   - `output_weight double precision NOT NULL DEFAULT 1.0`
   - `default_session_quota_units bigint NULL` (по умолчанию `NULL` = без ограничения, пока админ не включит; при желании сид/админ задаёт стартовые значения)
   - `default_weekly_quota_units bigint NULL`
   - `tenant_session_quota_units bigint NULL`
   - `tenant_weekly_quota_units bigint NULL`
   - `updated_at timestamptz NOT NULL DEFAULT now()`
2. **Расширение `role`:**
   - `session_quota_units bigint NULL`
   - `weekly_quota_units bigint NULL`
   - Существующие `maxSteps`, `maxTokens`, `maxRunSeconds` становятся редактируемыми через `PATCH /api/v1/roles/:id` (и `PUT /api/v1/admin/roles/:id/limits`) как предохранители одного запуска.
3. **Расширение `departments`:**
   - `session_quota_units bigint NULL`
   - `weekly_quota_units bigint NULL`
4. **`user_quota_override` (`user_id` PK, FK → `user(id)` ON DELETE CASCADE):**
   - `session_quota_units bigint NULL`
   - `weekly_quota_units bigint NULL`
   - `expires_at timestamptz NULL`
   - `note text NULL`
   - `updated_by varchar(100) NOT NULL`
   - `updated_at timestamptz NOT NULL DEFAULT now()`
5. **`quota_usage_window`:**
   - `scope_type varchar(16) NOT NULL` (`'user' | 'department' | 'tenant'`)
   - `scope_id bigint NOT NULL` (`userId`, `departmentId` или `1` для тенанта)
   - `window_kind varchar(16) NOT NULL` (`'session' | 'weekly'`)
   - `window_start timestamptz NOT NULL`
   - `window_end timestamptz NOT NULL`
   - `used_units bigint NOT NULL DEFAULT 0`
   - `bonus_units bigint NOT NULL DEFAULT 0`
   - `updated_at timestamptz NOT NULL DEFAULT now()`
   - `PRIMARY KEY (scope_type, scope_id, window_kind)`
6. **`quota_usage_entry` (журнал идемпотентности списаний):**
   - `run_id varchar(200) NOT NULL`
   - `step_id varchar(200) NOT NULL`
   - `user_id int NOT NULL`
   - `department_ids int[] NOT NULL DEFAULT '{}'`
   - `model_provider varchar(100) NOT NULL`
   - `model_id varchar(200) NOT NULL`
   - `input_tokens int NOT NULL`
   - `cached_input_tokens int NOT NULL DEFAULT 0`
   - `output_tokens int NOT NULL`
   - `weighted_units bigint NOT NULL`
   - `created_at timestamptz NOT NULL DEFAULT now()`
   - `PRIMARY KEY (run_id, step_id)` + индекс по `created_at` для периодической очистки старых записей (> 30 дней).

- **Алгоритм разрешения лимитов пользователя (`resolveEffectiveLimits(userId)`):**
  1. **Пользовательский уровень (`user`):**
     - Прочитать активный `user_quota_override` (`expires_at IS NULL OR expires_at > now`).
     - Прочитать `MAX(r.session_quota_units)` и `MAX(r.weekly_quota_units)` по `effective_user_role`.
     - Для каждого окна (`session`, `weekly`): `override ?? roleMax ?? policy.default*` (если все `null` → без персонального ограничения).
  2. **Уровень департаментов (`department`):**
     - Если у пользователя задан `departmentId`, получить массив `ancestors` департамента (включая сам департамент и всех предков до корня, в порядке от листа к корню).
     - Для каждого `deptId` из `ancestors` с непустым `session_quota_units` или `weekly_quota_units` проверяется соответствующее окно.
  3. **Уровень тенанта (`tenant`, `scopeId = 1`):**
     - Проверяются `tenant_session_quota_units` и `tenant_weekly_quota_units`, если заданы.
  4. **Итоговый вердикт:**
     - Для каждой применимой пары `(scope, window)` с заданным лимитом `limit`: `effectiveLimit = limit + bonusUnits`, `remaining = Math.max(0, effectiveLimit - usedUnits)`.
     - Если у любой пары `remaining === 0` → `exhausted = true`; при нескольких исчерпанных выбирается наиболее «жёсткая» с наибольшим `resetsAt` (показывает, когда реально вернётся доступ, с приоритетом: самый поздний `resetsAt`).
     - Иначе `remainingUnits = min(remaining по всем применимым парам)`, с указанием `limitingScope`, `limitingWindow`, `resetsAt`.

### Решение 4. Атомарность списаний и защита от гонок (Postgres + Redis)

- **Источник правды — PostgreSQL в транзакции с детерминированным порядком блокировок:**
  - `POST /internal/v1/runs/:runId/usage` выполняется в одной транзакции:
    1. `INSERT INTO quota_usage_entry (...) ON CONFLICT (run_id, step_id) DO NOTHING RETURNING weighted_units`.
    2. Если строка не вставлена (повторная доставка при ретрае Temporal) — списания НЕ выполняются; сразу возвращается текущее состояние квот и прежнее `weighted_units` из существующей строки.
    3. Иначе формируется отсортированный список ключей окон `(scope_type, scope_id, window_kind)` (порядок сортировки `tenant < department(asc id) < user` полностью исключает дедлоки между параллельными запросами одного отдела!).
    4. Для каждого окна выполняется `INSERT ... ON CONFLICT (scope_type, scope_id, window_kind) DO UPDATE`: если `EXCLUDED.window_start >= quota_usage_window.window_end` (окно истекло), счётчик сбрасывается (`used_units = EXCLUDED.used_units`, `bonus_units = 0`, новые `window_start`/`window_end`), иначе атомарно `used_units = quota_usage_window.used_units + EXCLUDED.used_units`.
    5. Транзакция возвращает актуальный расчёт `check(userId)` (`exhausted`, `quota`).
- **Кэш в Redis:** хранится только краткий read-through кэш состояния блокировки (с инвалидацией при любом списании, сбросе окна, бонусе или изменении политики) для ускорения `GET /api/v1/me/quotas`, тогда как `authorize`/`usage` работают напрямую по транзакционным строкам Postgres (5–8 строк по PK, < 3 мс).
- **Альтернатива:** хранить основной ledger только в Redis и сбрасывать в Postgres фоном. Отвергнута: при перезапуске Redis без AOF-fsync на каждый шаг теряются недельные бюджеты департаментов и идемпотентность `(runId, stepId)`.

### Решение 5. Разделение `AgentSpec.limits` и квот в `RunsService` и `CapabilityTokenClaims`

- **Предохранители запуска (`limits` в JWT):**
  - Для пользовательских агентов: `min(spec.limits, role.maxSteps/maxTokens/maxRunSeconds, tenant_policy.*)`.
  - Для системного `page-builder`: `min(spec.limits, tenant_policy.*)` (как уже зафиксировано в `runs.service.ts`).
- **Квоты (`quota` в JWT):**
  - На каждом `authorize`, `renew`, `upgrade` (`RunsService`) после проверки прав вызывается `QuotasService.checkForRun(m, userId, spec.model)`.
  - При `exhausted === true` → `HttpException(429, { code: 'quota_exceeded', message, quota })`.
  - При `exhausted === false` и наличии хотя бы одной настроенной квоты → в `CapabilityTokenClaims` добавляется опциональное поле `quota: { remainingUnits, limitingScope, limitingWindow, resetsAt, departmentName?, weights: { input, cachedInput, output, modelMultiplier } }`.
  - При отсутствии настроенных квот (все квоты `null`) поле `quota` не сериализуется в JWT → существующие тесты (`capability-token-doc.spec.ts`, `runs.e2e-spec.ts`) работают без изменений.
- **Приоритет политик при `agent-builder`:** `AgentsService.validate` продолжает проверять `AgentSpec.limits` только против предохранителей запуска роли (`role.maxSteps`, `role.maxTokens`, `role.maxRunSeconds`), которые теперь удобно редактируются в «Ролях».

### Решение 6. API, Админ-консоль и Cortex MCP

- **Новые эндпоинты Cortex:**
  - `GET /api/v1/me/quotas` (аутентифицированный пользователь) — личные окна + лимитирующий департамент + статус блокировки.
  - `POST /internal/v1/runs/:runId/usage` (`internal:runtime`) — идемпотентное списание расхода.
  - `GET /api/v1/admin/quotas/policy` (`admin:policy:read`) и `PUT /api/v1/admin/quotas/policy` (`admin:policy:write`) — настройка окон, весов, дефолтов и общего лимита тенанта.
  - `PUT /api/v1/admin/roles/:id/limits` (`admin:roles:update` или `admin:policy:write`) — обновление предохранителей и квот роли.
  - `GET /api/v1/admin/departments/:id/quotas` (`admin:departments:read`), `PUT /api/v1/admin/departments/:id/quotas` (`admin:policy:write`), `POST /api/v1/admin/departments/:id/quotas/reset` и `.../bonus` (`admin:policy:write`).
  - `GET /api/v1/admin/users/:id/quotas` (`admin:users:read`), `PUT /api/v1/admin/users/:id/quotas/override` (`admin:policy:write`), `DELETE /api/v1/admin/users/:id/quotas/override`, `POST /api/v1/admin/users/:id/quotas/reset`, `POST /api/v1/admin/users/:id/quotas/bonus` (`admin:policy:write`).
  - Расширение `PATCH /api/v1/admin/settings/llm/:id` (`admin:settings:write`) валидацией опционального `costMultiplier` (`0.1..100`) на элементах `models`.
- **Админ-консоль (`admin/`):**
  - В `console.tsx` под `settings` добавляется пункт `{ key: "quotas", label: "Квоты и лимиты", icon: Gauge, need: ["admin:policy:read"] }`.
  - В `roles.tsx` карточка «Лимиты запусков» становится редактируемой формой (предохранители + сессионная и недельная квоты).
  - В `departments.tsx` добавляется блок «Бюджет подразделения» с прогресс-барами, настройкой и оперативным сбросом/бонусом.
  - В `users.tsx` добавляется карточка «Квоты и расход» с прогресс-барами, персональным override и кнопками «Сбросить сессионное окно» / «Выдать бонус» с диалогом подтверждения и причиной.
  - В `llm-settings.tsx` добавляется числовое поле `costMultiplier` на модель.
  - Все строки добавляются в 9 словарей `admin/lib/i18n/`.
- **Cortex MCP (`src/modules/mcp/catalog.ts`):**
  - Новые инструменты: `quota_policy_get`, `quota_policy_set`, `role_limits_set`, `department_quotas_get`, `department_quotas_set`, `user_quotas_get`, `user_quota_override_set`, `user_quota_reset`, `user_quota_bonus_grant` (все проксируют в соответствующие админ-эндпоинты).

## Risks / Trade-offs

- **[Перерасход в пределах одного последнего шага модели]** → Поскольку точный расход шага известен только после ответа LLM, последний допустимый шаг может перевести `used` слегка выше `limit` (например, `100.8%`), после чего следующий шаг/запуск немедленно блокируется жёстким стопом. Это стандартный и предсказуемый trade-off без искусственного урезания `maxOutputTokens` на каждом вызове.
- **[Перевод пользователя между отделами меняет применимый бюджет]** → Документировано и проверено сценарием: прошлые списания остаются в статистике прежнего отдела, новые проверяются и списываются по `ancestors` нового отдела.
- **[Недоступность Cortex при списании шага]** → Обрабатывается на стороне `megabrain-core` локальным контролем `remainingUnits` из JWT и ретраем `reportUsage` с идемпотентным `stepId`, чтобы перезапуск Cortex не приводил к двойным списаниям или бесконтрольному расходу.
- **[Увеличение нагрузки на БД от `POST /internal/v1/runs/:runId/usage`]** → Запрос выполняется один раз на шаг модели (секунды между шагами), обновляет 2–6 строк по PK в отсортированном порядке; `quota_usage_entry` очищается фоновой задачей старше 30 дней.

## Migration Plan

1. Применить обратимую миграцию TypeORM `StructuredTokenQuotas` (`up`: создание таблиц `quota_policy` с дефолтной строкой `id = 1`, `user_quota_override`, `quota_usage_window`, `quota_usage_entry`, добавление nullable-колонок в `role` и `departments`; `down`: удаление добавленных колонок и таблиц).
2. Значения квот по умолчанию на существующих ролях/департаментах стартуют как `NULL` (без неожиданной блокировки существующих инсталляций до явной настройки администратором в `/settings/quotas` или через сид стенда).
3. Обновить `@megabrain/contracts` (аддитивное поле `quota` в `CapabilityTokenClaims` и схемы `ReportUsage*` / `UserQuotaSnapshot`) и пересобрать `megabrain-cortex` + `admin/` + `megabrain-core` + `megabrain-client`.
4. Откат: отключение квот сводится к сбросу лимитов в `NULL` через `/settings/quotas` или выполнению `npm run migration:revert`.
