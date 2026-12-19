# Design

## Context

Мотивация и полный перечень узких мест Этапа 2 описаны в [proposal.md](./proposal.md) и отчёте аудита (`performance-and-duplication-audit.md`, разделы 1.2, 1.4). Этап 2 опирается на исправленный пул PostgreSQL и 7 индексов Этапа 1 (`perf-commonize-stage-1`) и решает четыре системных узких места backend и два узких места Admin Console:

1. `User` имеет 4 `eager: true` связи (`organization`, `department`, `status`, `roles`), а `Session` — 2 (`user`, `device`). В `userFromSessionToken` сначала грузится `users.findOne({ id }, relations)`, затем `sessions.findOne({ where: { id: sessionId } })` (которая каскадно тянет второй полный граф `User` + `Device` + `Role` + `Department` + `Organization` + `Status`), а `McpService.authenticate` после `userFromSessionToken` ещё раз вызывает `sessions.findOne` (`4×` загрузки). Дополнительно `attachEffectiveRoles` выполняет 2 SQL-запроса на каждый запрос.
2. `QuotasService.recordUsage` в цикле делает 6–12 одиночных `INSERT ... ON CONFLICT DO UPDATE` по `quota_usage_window`, начиная с глобальной строки `tenant`, затем вызывает `checkForRun()`, заново перечитывая `quota_policy`, цепочку департаментов и все окна (итого 17–22 запроса под локом), а при наличии `deptIds` вызывает `invalidateAllCache()` (`INCR mb:quota:gen`), обнуляя кэш всех пользователей тенанта.
3. `ObservabilityIngestService.ingestEvents` открывает отдельную транзакцию и 5–7 SQL-запросов на каждое событие (500–700 запросов на батч из 100 событий до первого `heartbeat()` в `ObservabilityConsumer`).
4. `console.controller.ts` загружает все строки `users`, `devices`, `agents`, `connections` в RAM и пагинирует в JS, а `GET /admin/roles` и `GET /admin/databases` вызывают `permissionsOfRole` / `RoleAccessController.consoleOf` в цикле `N` раз (2N+1).
5. В `admin/` `console.tsx` статически импортирует 9 секций, `role-access.tsx` статически тянет `JsonEditor` (CodeMirror), `mcp-wizard.tsx` делает `import("simple-icons")` (~3 000 SVG), а `/api/[...path]/route.ts` не защищён от гонки параллельных `refresh_token` и буферизует каждый ответ через `arrayBuffer()` без таймаута.
6. Неизменное ограничение: двухконтурная приватность (никакого контента документов, чанков, сниппетов и векторов в Cortex).

## Goals / Non-Goals

### Goals
- Сократить число SQL-запросов на каждый аутентифицированный HTTP- и MCP-вызов в 3–5× и убрать каскадные `JOIN` из `User`/`Session`.
- Сократить число SQL-запросов в `QuotasService.recordUsage` с 17–22 до ~4–5 без потери детерминированного порядка блокировок и без глобального сброса кэша Redis.
- Снизить число транзакций и SQL-запросов в Kafka-консьюмере наблюдаемости на порядок (до ~1 TX / 50 событий) и исключить ребалансировку через промежуточные `heartbeat()`.
- Обеспечить константную память и `O(1)` число SQL-запросов на страницу админ-списков (`users`, `devices`, `agents`, `connections`, `roles`, `databases`).
- Существенно уменьшить стартовый JS-бандл Admin Console и сделать серверный прокси устойчивым к параллельному refresh и зависаниям upstream.

### Non-Goals
- Рефакторинг `LlmService` (Embedding/Reranker), `VaultModule`, `safe-fetch`, `ZodValidationPipe`, `GovernanceTransactionHelper` и подключение `@megabrain/contracts` `0.2.0` в `admin/` — выполняются на Этапе 3 (`perf-commonize-stage-3`).
- Изменение внешних JSON-форматов REST/internal/admin API или схемы БД.

## Decisions

### 1. Снятие `eager: true` на `User`/`Session`, легковесная проверка сессии и кэш прав `(userId, pv)`
- **Решение:**
  - Убрать `eager: true` со всех 4 связей `User` и 2 связей `Session`. Провести аудит всех вызовов `getRepository(User)` / `getRepository(Session)` / `UsersService` / `SessionService` в `src/` и явно указать минимально необходимые `relations` (или `select`) в каждом вызывающем месте.
  - В `SessionService` добавить метод `findActiveMeta(sessionId: number)` — один параметризованный запрос `SELECT id, "userId", channel, "clientId", "lastSeenAt" FROM session WHERE id = $1 AND "deletedAt" IS NULL` без `JOIN`.
  - В `userFromSessionToken` загружать `User` только с нужными полями (`id`, `statusId`/`status`, `departmentId`, `email`, `language`), проверять сессию через `findActiveMeta` и возвращать метаданные сессии в `request` (`sessionMeta`), чтобы `McpService.authenticate` не ходил в таблицу `session` повторно.
  - В `AuthzService` (и `UsersService.attachEffectiveRoles`) добавить in-memory LRU/TTL-кэш эффективных прав и ролей с ключом `${userId}:${pv}` (размер до `2_000` записей, TTL 60 с; `pv` читается из легковесного кэша или быстрого `SELECT version FROM policy_version`). Поскольку каждая мутация ролей, прав или департамента инкрементирует `pv`, изменение прав отражается немедленно без задержки.
- **Альтернатива:** кэшировать права в Redis по `userId` с ручной инвалидацией из каждого сервиса. Отклонено: ключ `(userId, pv)` в памяти процесса проще, не добавляет сетевой hop и гарантированно консистентен со всеми существующими точками `policy.bump()`.

### 2. Батчевый `UNNEST ... RETURNING` в `QuotasService.recordUsage` и точечная инвалидация Redis
- **Решение:**
  - Собрать детерминированно отсортированный список ключей `sortedKeys` (`sortWindowLockKeys`: `department` по возрастанию `id` → `user` → `tenant`, или сохранённый существующий порядок блокировок `tenant < department(id asc) < user`, главное — единый для всех транзакций; `INSERT ... SELECT ... FROM UNNEST(...) ORDER BY ord` сохраняет порядок захвата row-level lock в PostgreSQL).
  - Примечание по порядку блокировок: чтобы снизить конкуренцию на строках `tenant`, вычислять `quota_usage_entry` и все вычисления до записи в `quota_usage_window` и обновлять все окна одним `INSERT INTO quota_usage_window ... SELECT ... FROM UNNEST($1::text[], $2::bigint[], $3::text[], $4::timestamptz[], $5::timestamptz[], $6::bigint[]) AS v(...) ON CONFLICT ("scope_type", "scope_id", "window_kind") DO UPDATE SET ... RETURNING "scope_type", "scope_id", "window_kind", "window_start", "window_end", "used_units", "bonus_units"`.
  - Добавить в `evaluateUserInternal(m, userId, model, now, preloaded?)` опциональный объект `preloaded: { policy, departments, modelMultiplier, windows }` — `recordUsage` передаёт уже загруженные политику, департаменты, множитель и возвращённые `RETURNING` строки окон, полностью исключая повторный `checkForRun()`-перечитку.
  - В Redis перейти на композитный ключ кэша `mb:quota:me:${tenantGen}:${deptGensHash}:${userId}` (или хранить в кэше `deptIds` и считывать `MGET` поколений `mb:quota:gen:tenant`, `mb:quota:gen:dept:${id}` + ключ `mb:quota:me:${userId}`): при списании пользователя без изменения политики тенанта удаляется только `DEL mb:quota:me:${userId}` и инкрементируются только `INCR mb:quota:gen:dept:${deptId}` для его цепочки отделов (через Redis pipeline). Если у тенанта задан общий лимит и он изменяется, обновляется отдельное поколение тенанта только при наличии активного лимита тенанта; иначе кэш несвязанных отделов и пользователей не затрагивается.
- **Альтернатива:** перенести списание квот в асинхронный буфер в памяти. Отклонено: спецификация `token-quotas` требует синхронного идемпотентного списания `(runId, stepId)` с немедленным возвратом актуального `exhausted`.

### 3. Батчевый `ObservabilityIngestService.ingestBatch` и промежуточный `heartbeat()`
- **Решение:**
  - В `ObservabilityIngestService` добавить `ingestBatch(rawEvents: unknown[], opts?: { chunkSize?: number; onChunkDone?: (processedIndex: number) => Promise<void> })` (и делегировать `ingestEvents` в `ingestBatch` с `chunkSize = 50`).
  - Внутри одной транзакции на чанк (<= 50 валидных событий):
    1. Один батчевый `INSERT INTO agent_run_event (...) SELECT * FROM UNNEST(...) ON CONFLICT (event_id) DO NOTHING RETURNING event_id` — возвращает только уникальные новые `event_id` (дедупликация сохраняется 1-в-1).
    2. Один батчевый lookup `departmentId` по уникальным `userId` (`SELECT id, "departmentId" FROM "user" WHERE id = ANY($1)`) и `parentRunId` по уникальным `runId` (`SELECT "runId", "parentRunId" FROM run_grant WHERE "runId" = ANY($1)`).
    3. Свёртка в памяти обновлений по `runId` и по ключу `(day, tenant, user_ref, agent_id, model_id, space_id)` для `usage_daily` с последующими сгруппированными `UNNEST` upsert-запросами (сохраняя порядок терминальных статусов и дедупликацию).
  - В `ObservabilityConsumer.eachBatch` разбивать сообщения на чанки по 50, после каждого чанка вызывать `resolveOffset(lastOffsetOfChunk)` и `await heartbeat()`, проверяя `isRunning() && !isStale()`.
- **Альтернатива:** обрабатывать события параллельно через `Promise.all` по 10 транзакций. Отклонено: параллельные транзакции для одного `run_id` и одних строк `usage_daily` вызывают дедлоки и исчерпание пула БД.

### 4. Серверная SQL-пагинация админ-списков и устранение 2N+1
- **Решение:**
  - Выделить переиспользуемый хелпер `sqlPaginate` (парсинг `page`/`limit`/`sort` по белому списку колонок) и переписать:
    - `GET /admin/users`: `QueryBuilder` по `user` с `LEFT JOIN departments`, фильтрами `ILIKE` по `email`/`firstName`/`lastName`, `statusId`, `EXISTS` по `effective_user_role` (фильтр `role`), фильтром департамента/поддерева (`$id = ANY(d.ancestors)` / `UserScopeService`), `ORDER BY` по белому списку, `LIMIT`/`OFFSET`, и отдельной загрузкой `roles` только для пользователей текущей страницы (`<= 200` строк).
    - `GET /admin/devices`: `QueryBuilder` по `device` с `INNER JOIN "user"`, `WHERE`/`ORDER BY`/`LIMIT`/`OFFSET`.
    - `GET /admin/agents`: `QueryBuilder` по `agent` с `LEFT JOIN "user"` и подзапросом/CTE количества версий только для текущей страницы.
    - `GET /admin/connections`: `QueryBuilder` по `connection` с агрегацией `COUNT(*) FILTER (WHERE NOT missing)` и `COUNT(*) FILTER (WHERE NOT missing AND "riskClass" IS NULL)` через `LEFT JOIN` / подзапрос по `connection_tool`.
  - В `GET /admin/roles` и `GET /admin/databases` (`databases.controller.ts`): добавить батчевые методы `AuthzService.permissionsByRoles(roleIds)` (`SELECT "roleId", permission FROM authz_grant WHERE "roleId" = ANY($1)`) и `RoleAccessController.consoleByRoles(ds, roleIds)` (1 запрос по `role_permission`), заменив циклы `for (const r of roles)` на `Map<roleId, string[]>`.
- **Альтернатива:** добавить полнотекстовое кэширование списков в Redis. Отклонено: админ-списки должны мгновенно отражать изменения ролей/блокировок и соблюдать `UserScopeService`; SQL-пагинация + индексы дают предсказуемый ответ за миллисекунды.

### 5. Ленивая загрузка Admin Console и отказ от полного `import("simple-icons")`
- **Решение:**
  - В `admin/components/console.tsx` перевести все 9 оставшихся разделов (`UsersSection`, `RolesSection`, `AgentsSection`, `ToolsSection`, `DatabasesSection`, `DepartmentsSection`, `AuditSection`, `SpacesSection`, `ContextsSection`) на `dynamic(() => import(...).then((m) => m.<Name>), { ssr: false })` по единому паттерну, уже используемому для `BuilderEditor` и секций `settings/*`.
  - В `admin/components/role-access.tsx` загружать `JsonEditor` через `dynamic(() => import("@/components/json-editor").then((m) => m.JsonEditor), { ssr: false })`, чтобы `@codemirror/*` и `@uiw/react-codemirror` не попадали в бандл визуального режима.
  - В `admin/components/mcp-wizard.tsx` убрать `import("simple-icons")`, заменив на статическую курируемую карту `admin/lib/brand-icons.ts` (~40–60 популярных официальных MCP-вендоров: GitHub, Notion, Slack, Linear, Jira, Confluence, Stripe, Figma, Sentry, Cloudflare, Supabase, Postgres, GitLab, Google, Microsoft, AWS и др., `< 15 KB` всего) с автоматическим фоллбэком на серверную иконку каталога (`/api/admin/mcp-catalog/.../icon`) и буквенный инициал. Если в каталоге есть дополнительные официальные бренды, их SVG извлекается однократно на этапе сборки/сида либо через курируемый список.
  - В `admin/next.config.mjs` добавить `experimental: { optimizePackageImports: ["lucide-react", "radix-ui"] }`.
- **Альтернатива:** вынести `simple-icons` в отдельный API-роут Next.js. Приемлемая альтернатива (и совместима с тем же контрактом `Brand`), но курируемая карта ~50 вендоров не требует держать `simple-icons` в runtime-зависимостях standalone-образа и не создаёт лишний HTTP-запрос на каждую карточку каталога.

### 6. Single-flight refresh сессии и потоковое проксирование `/api/[...path]`
- **Решение:**
  - В `admin/lib/server/session.ts` добавить модульный `Map<string, Promise<RefreshOutcome>>` (ключ — SHA-256 хэш `refresh_token`, не сам токен в открытом виде) и короткий grace-кэш (`5–10 с`, ограниченный по размеру) успешно обновлённой пары `(oldRefreshHash -> newSession)`, чтобы запросы, пришедшие со старой cookie в момент пока браузер ещё не получил `Set-Cookie` от первого запроса, получили свежий `Session` без повторного обращения к `/oauth/token` и без ложного `401`.
  - В `tokenRequest` и `fetch(url, ...)` внутри `admin/app/api/[...path]/route.ts` передавать `signal: AbortSignal.timeout(Number(process.env.CORTEX_PROXY_TIMEOUT_MS ?? 30_000))` (для `tokenRequest` — `10_000 мс`) и перехватывать `TimeoutError`/`AbortError` с возвратом `504 { code: "upstream_timeout" }` (не очищая cookie сессии).
  - В `admin/app/api/[...path]/route.ts` убрать `await upstream.arrayBuffer()` и передавать `upstream.body` напрямую в `new NextResponse(upstream.body, { status: upstream.status, headers })` (для статусов без тела `204`/`304` передавать `null`, а `content-length`/`content-encoding` корректно пропускать без конфликта с transfer-encoding).
- **Альтернатива:** использовать Redis-лок в Next.js сервере. Отклонено для single-instance Admin Console (добавляет новую зависимость в `admin/`); in-memory single-flight + короткий grace-кэш решает 100% браузерных гонок (5–10 параллельных запросов при открытии вкладки) без внешней инфраструктуры.

## Risks / Trade-offs

- **[Снятие `eager: true` на `User`/`Session` может вызвать `undefined` на связях в редко вызываемом контроллере]** → Выполнить полный grep по репозиторию для `User` и `Session`, явно прописать `relations` во всех сервисах/контроллерах, прогнать весь Jest unit + e2e набор и добавить регрессионные тесты ключевых путей (`auth`, `sso`, `mcp`, `console`, `runs`, `spaces`, `departments`, `directory-sync`).
- **[Grace-кэш refresh-токена в `admin/lib/server/session.ts` хранит свежую сессию в RAM Next-сервера несколько секунд]** → Ключ кэша — только SHA-256 хэш старого токена, TTL жёстко ограничен `10 с`, размер ограничен LRU (`max 500`), запись немедленно удаляется при явном logout (`/auth/logout`), а сам токен по-прежнему не покидает серверный процесс и `HttpOnly` cookie.
- **[Батчевое `UNNEST` в `ObservabilityIngestService` при дубликатах `run_id` внутри одного чанка]** → В PostgreSQL `INSERT ... ON CONFLICT DO UPDATE` падает с `cannot affect row a second time`, если внутри одного `UNNEST` дважды встречается один и тот же конфликтный ключ (`run_id` или PK `usage_daily`). Обязательно сворачивать (merge/aggregate) события одного `run_id` и одного ключа `usage_daily` в памяти до передачи в `UNNEST`.
- **[Удаление полного `import("simple-icons")` не покажет брендовый SVG для редкого нового вендора]** → `ServerIcon` уже имеет каскадный фоллбэк на иконку реестра Cortex и буквенный инициал, так что визуальной поломки не произойдёт.

## Migration Plan

1. Требует предварительно применённого Этапа 1 (`perf-commonize-stage-1`, включая пул БД и 7 индексов).
2. Новых миграций БД не требуется; все изменения кода полностью обратно совместимы по REST/internal API и схеме таблиц.
3. Развёртывание: выкатить backend Cortex (с включённой проверкой метрик времени ответа `/internal/v1/runs/*/usage`, `/admin/*` и лага Kafka `cortex-observability`), затем Admin Console.
4. Откат: безопасный откат сборки backend и/или `admin/` на предыдущий релиз без миграционных действий.
