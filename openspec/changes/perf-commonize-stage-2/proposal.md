# Proposal

## Why

После закрытия базовых проблем пула БД и индексов на Этапе 1 главными ограничителями пропускной способности и скорости отклика `megabrain-cortex` остаются структурные N+1/каскадные узкие места в runtime-путях и тяжёлый бандл/прокси Admin Console: `eager: true` на 4 связях `User` и 2 связях `Session` заставляет каждый HTTP-запрос дважды загружать полный граф пользователя (а каждый MCP-вызов — `4×`), `QuotasService.recordUsage` выполняет `17–22` последовательных SQL-запроса под блокировкой тенанта и сбрасывает кэш всех пользователей через `INCR mb:quota:gen`, Kafka-консьюмер `ObservabilityIngestService` делает `500–700` запросов на батч из 100 событий без промежуточного `heartbeat()`, `console.controller.ts` загружает все таблицы в RAM для JS-пагинации и допускает 2N+1 в `/admin/roles` и `/admin/databases`, а Admin Console статически бандлит все 9 секций, CodeMirror и ~3 000 SVG из `simple-icons` и страдает от гонки параллельных `refresh_token` в `/api/[...path]`. Этап 2 устраняет эти узкие места без изменения внешних API и при строгом сохранении двухконтурной приватности.

## What Changes

- **Пропускная способность runtime-путей Cortex (`cortex-runtime-throughput`):**
  - Снять `eager: true` с 4 связей `User` (`organization`, `department`, `status`, `roles`) и 2 связей `Session` (`user`, `device`), перевести проверку сессии в `session-token.ts` и `mcp.service.ts` на однострочный легковесный запрос и добавить кэш эффективных прав по ключу `(userId, policyVersion)` (устраняя 2× HTTP / 4× MCP каскадных загрузок графа).
  - Перевести `QuotasService.recordUsage` (`src/modules/quotas/quotas.service.ts`) на один батчевый `INSERT INTO quota_usage_window ... SELECT ... FROM UNNEST(...) ON CONFLICT DO UPDATE ... RETURNING` с детерминированным порядком строк (без дедлоков), передавать уже загруженные/обновлённые окна напрямую в `evaluateUserInternal()` и заменить глобальный `INCR mb:quota:gen` на точечную инвалидацию по `userId` и `deptId` (с отдельными поколениями департаментов и глобальным сбросом только при изменении политики тенанта).
  - Перевести `ObservabilityIngestService` (`src/modules/observability/observability.ingest.service.ts`) и `ObservabilityConsumer` (`observability.consumer.ts`) на батчевый метод `ingestBatch` (~50 событий на транзакцию с групповой вставкой `agent_run_event`, батчевым lookup `department_id`/`parent_run_id` и агрегированными обновлениями `agent_run`/`usage_daily`) и вызов `heartbeat()` между порциями.
  - Перевести `GET /admin/users`, `/admin/devices`, `/admin/agents`, `/admin/connections` в `src/modules/console/console.controller.ts` на серверную SQL-пагинацию (`WHERE`/`ORDER BY`/`LIMIT`/`OFFSET` + `COUNT`) с сохранением subtree-ограничения `UserScopeService`, и устранить 2N+1 в `GET /admin/roles` и `GET /admin/databases` (`databases.controller.ts`) батчевыми запросами прав.
- **Производительность бандла и серверного прокси Admin Console (`admin-console-performance`):**
  - Перевести все 9 оставшихся статически импортируемых разделов в `admin/components/console.tsx` (`UsersSection`, `RolesSection`, `AgentsSection`, `ToolsSection`, `DatabasesSection`, `DepartmentsSection`, `AuditSection`, `SpacesSection`, `ContextsSection`) и `JsonEditor` в `admin/components/role-access.tsx` на ленивую загрузку `next/dynamic(..., { ssr: false })`.
  - Заменить полный `import("simple-icons")` (~3 000 SVG-путей) в `admin/components/mcp-wizard.tsx` на компактную курируемую карту иконок официальных MCP-вендоров или серверный endpoint иконок (с сохранением фоллбэка на иконку каталога и инициал).
  - Включить `experimental.optimizePackageImports` (`lucide-react`, `radix-ui`) в `admin/next.config.mjs`.
  - Реализовать single-flight блокировку обновления `refresh_token` в `admin/lib/server/session.ts` (исключающую разлогин при параллельных запросах на границе истечения access-токена) и добавить явный таймаут + потоковое проксирование `upstream.body` (без полной буферизации `arrayBuffer()`) в `admin/app/api/[...path]/route.ts`.

## Что отложено на следующие этапы

- **Этап 3 (`perf-commonize-stage-3`):** структурная унификация ~1 830 LOC дублирования Embedding и Reranker (`AuxiliaryModelService` + `<AuxiliaryModelSettingsCard />`), вынос глобального `VaultModule`, единый защищённый `safe-fetch.ts` (SSRF DNS-проверка, streaming byte-cap, draining тела), `ZodValidationPipe`, `GovernanceTransactionHelper`, подключение `@megabrain/contracts` `0.2.0` в `admin/` через vendored `.tgz` и общие UI-примитивы Admin Console (`<EntityQuotasCard>`, `<WizardStepper>`, `<ModalDialog>`, `useAsyncAction`, `<DbEnginePicker>`, кириллический slugifier).
- **Смежные репозитории (`megabrain-core`, `megabrain-client`):** батчинг стриминга LLM-токенов, вынос S3 I/O из PG-транзакций Space, S3-стейджинг Temporal и оптимизация React-рендеринга десктоп-клиента выполняются в соответствующих репозиториях.
- **Инвариант двухконтурной приватности (навсегда вне области Cortex):** батчинг наблюдаемости, кэши прав/квот и потоковый прокси Admin Console работают исключительно с метаданными, счётчиками и идентификаторами и никогда не хранят или не передают контент документов.

## Capabilities

### New Capabilities

- `cortex-runtime-throughput`: устранение `eager: true` каскадов `User`/`Session`, кэширование эффективных прав по `(userId, pv)`, батчевое `UNNEST`-списание квот с точечной инвалидацией Redis, батчевый Kafka-инжест наблюдаемости с `heartbeat()` и серверная SQL-пагинация админ-списков без 2N+1.
- `admin-console-performance`: ленивая загрузка 9 разделов и `JsonEditor` через `next/dynamic`, отказ от полного `import("simple-icons")`, `optimizePackageImports`, single-flight refresh сессии и потоковый прокси `/api/[...path]` с таймаутом.

### Modified Capabilities

Нет (все существующие функциональные контракты, схемы ответов и права доступа сохраняются полностью обратно совместимыми; требования производительности и сквозной пропускной способности выделены в новые capabilities).

## Impact

- Backend Cortex (`src/`): `src/modules/users/entities/user.entity.ts`, `src/modules/session/entities/session.entity.ts`, `src/modules/session/session.service.ts`, `src/modules/users/users.service.ts`, `src/modules/auth/strategies/session-token.ts`, `src/modules/departments/effective-roles.ts`, `src/modules/authz/authz.service.ts`, `src/modules/mcp/mcp.service.ts`, `src/modules/quotas/quotas.service.ts`, `src/modules/observability/observability.ingest.service.ts`, `src/modules/observability/observability.consumer.ts`, `src/modules/console/console.controller.ts`, `src/modules/console/databases.controller.ts` + явные `relations` во всех вызывающих сервисах `User`/`Session`.
- Admin Console (`admin/`): `admin/components/console.tsx`, `admin/components/role-access.tsx`, `admin/components/mcp-wizard.tsx`, `admin/next.config.mjs`, `admin/lib/server/session.ts`, `admin/app/api/[...path]/route.ts`.
- Зависимости и БД: новые миграции БД не требуются (опирается на 7 индексов Этапа 1); совместимо с текущим Redis/Kafka/PostgreSQL стеком.
