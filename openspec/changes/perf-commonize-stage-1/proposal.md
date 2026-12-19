# Proposal

## Why

Аудит производительности и дублирования кода (`performance-and-duplication-audit.md`) выявил в `megabrain-cortex` критические дефекты горячего пути, вызывающие исчерпание пула PostgreSQL, полные сканы таблиц, штормы SQL-запросов из Admin Console и расхождения с `@megabrain/contracts`: `DATABASE_MAX_CONNECTIONS` парсится по основанию `20` и никогда не передаётся в `extra.max` TypeORM (фактический лимит пула жёстко равен `10`), отсутствуют 7 индексов горячих таблиц и очистка `outbox_event`/`quota_usage_entry`, `RunsService.authorize` сканирует полные таблицы инструментов даже при пустых `refs`, `quota-calc.ts` пересоздаёт 18–26 `Intl.DateTimeFormat` на каждый LLM-шаг, а Admin Console плодит двойные фетчи, не-debounced фильтры и бесконечный холостой `requestAnimationFrame`. Этап 1 закрывает все низкорисковые быстрореализуемые исправления корректности и критических просадок I/O и CPU при сохранении всех внешних контрактов и инварианта двухконтурной приватности.

## What Changes

- **Пул соединений PostgreSQL, 7 отсутствующих индексов и ограниченная очистка растущих таблиц (`cortex-db-reliability`):**
  - Исправить `parseInt(process.env.DATABASE_MAX_CONNECTIONS, 20)` на десятичную систему (`10`) в `src/config/database.config.ts` и пробросить `extra: { max, idleTimeoutMillis, connectionTimeoutMillis }` в `src/database/typeorm-config.service.ts`.
  - Добавить обратимую идемпотентную миграцию `src/database/migrations/1798000000000-PerformanceIndexes.ts` с 7 индексами горячих таблиц (`audit_record`, `agent_run (COALESCE(started_at, updated_at))`, `agent_run_event (run_id, type)`, `agent_watch (tenant, user_ref)`, `usage_daily (tenant, user_ref, day DESC)`, `run_permission_set ("runId", id DESC)`, частичный `outbox_event WHERE "publishedAt" IS NULL`) и вспомогательными индексами для очистки.
  - Добавить периодическую ограниченную (batched) очистку устаревших опубликованных записей `outbox_event` и истёкших записей идемпотентности `quota_usage_entry`.
- **Быстрые победы авторизации запусков (`run-authorization`):**
  - Ранний возврат `[]` при `refs.length === 0` в `ToolsService.check()` и `ConnectionsService.check()` без полного сканирования `builtin_tool` и `connection_tool` (включая JSONB `inputSchema`).
  - Однозапросный `getAncestorsForUser` (`JOIN departments` с явным выбором `ancestors`, минуя двойной запрос из-за `select: false` на `Department.ancestors`).
  - Кэширование расшифрованного/сконструированного `KeyObject` и PEM-строки по `kid` в `KeysService` с инвалидацией при ротации.
  - Переиспользование уже загруженных `AgentVersion`, `permissionsOfUser` и `tenantPolicy` внутри транзакции `RunsService` (`authorize`/`compute`/`issue`) без повторных обращений в БД.
- **Кэш форматтеров таймзон квот (`token-quotas`):**
  - Кэширование `Intl.DateTimeFormat` по ключу IANA-таймзоны (с ограниченным размером кэша) в `src/modules/quotas/quota-calc.ts`.
- **Гигиена сетевых запросов и холостого RAF в Admin Console (`admin-console`):**
  - Вынос перевода fallback-сообщений об ошибке на этап рендера в `admin/lib/use-list.ts` (`useList`, `useOne`) с удалением `t` из массива зависимостей fetch-эффектов.
  - Поддержка `AbortController` в `admin/lib/api.ts`/`use-list.ts` и хук `useDebouncedValue` (`250 мс`) на текстовых фильтрах списков и `agent-telemetry.tsx` для предотвращения штормов до 150 SQL-запросов на введённое слово.
  - Остановка холостого `requestAnimationFrame` в `admin/lib/smooth-scroll.ts` (`useSmoothScroll`) при покое контейнера и возобновление при пользовательском вводе/программном скролле.
- **Устранение живых расхождений с контрактами (`context-governance`):**
  - Выравнивание `IndexStatus` в `admin/components/sections/contexts.tsx` с `"processing" | "error"` на `"indexing" | "failed"`.
  - Выравнивание границ конфигурации в `src/modules/llm/llm.service.ts` (`RerankerUpdate.topN`: `1..50`, `EmbeddingUpdate.batchSize`: `1..512`, по умолчанию `64`) с `@megabrain/contracts`.

## Что отложено на следующие этапы

- **Этап 2 (`perf-commonize-stage-2`):** снятие `eager: true` каскадов на `User`/`Session` и кэширование эффективных прав по `(userId, pv)`, батчевое списание квот через `UNNEST ... RETURNING` и точечная инвалидация Redis, батчевый Kafka-инжест наблюдаемости (~50 событий/TX + mid-batch `heartbeat`), серверная SQL-пагинация административных списков и устранение 2N+1 в `/admin/roles` и `/admin/databases`, ленивая загрузка разделов Admin Console / `JsonEditor` / замена `import("simple-icons")`, single-flight refresh и потоковый прокси `/api/[...path]`.
- **Этап 3 (`perf-commonize-stage-3`):** унификация Embedding & Reranker (`AuxiliaryModelService` + `<AuxiliaryModelSettingsCard />`), глобальный `VaultModule`, `safe-fetch.ts` (SSRF/byte-cap/draining), `ZodValidationPipe`, `GovernanceTransactionHelper`, подключение `@megabrain/contracts` `0.2.0` в `admin/` через vendored `.tgz` и общие UI-примитивы Admin Console.
- **Смежные репозитории (`megabrain-core`, `megabrain-client`):** изменения потокового hot path, Space PG/S3, Electron main/renderer и пакетов `@megabrain/contracts`/`@megabrain/docx-kit` ведутся в отдельных change-папках соответствующих репозиториев.
- **Инвариант двухконтурной приватности (навсегда вне области Cortex):** хранение, кэширование или возврат текстов документов, чанков, сниппетов и векторов в Cortex и Admin Console не допускается ни на одном этапе.

## Capabilities

### New Capabilities

- `cortex-db-reliability`: корректный разбор настроек пула соединений PostgreSQL (`DATABASE_MAX_CONNECTIONS` и `extra.{max,idleTimeoutMillis,connectionTimeoutMillis}`), 7 индексов горячих таблиц в миграции `1798000000000-PerformanceIndexes.ts` и ограниченная фоновая очистка `outbox_event` и `quota_usage_entry`.

### Modified Capabilities

- `run-authorization`: ранний возврат при пустых `refs` в `ToolsService.check`/`ConnectionsService.check`, однозапросное получение `Department.ancestors`, кэширование `KeyObject`/PEM в `KeysService` и устранение двойной загрузки сущностей в `RunsService`.
- `token-quotas`: кэширование `Intl.DateTimeFormat` по IANA-таймзоне в `quota-calc.ts`.
- `admin-console`: стабильный `useList`/`useOne` без повторных запросов при смене `t`, отмена устаревших запросов через `AbortController`, debounce `250 мс` текстовых фильтров и остановка холостого `requestAnimationFrame` в `useSmoothScroll`.
- `context-governance`: выравнивание `IndexStatus` (`indexing`/`failed`) в Admin Console и границ `topN`/`batchSize` в `LlmService` с `@megabrain/contracts`.

## Impact

- Backend Cortex (`src/`): `src/config/database.config.ts`, `src/config/config.type.ts`, `src/database/typeorm-config.service.ts`, `src/database/migrations/1798000000000-PerformanceIndexes.ts` (новая миграция), `src/modules/outbox/`, `src/modules/quotas/` (`quota-calc.ts`, очистка `quota_usage_entry`), `src/modules/tools/tools.service.ts`, `src/modules/connections/connections.service.ts`, `src/modules/keys/keys.service.ts`, `src/modules/runs/runs.service.ts`, `src/modules/llm/llm.service.ts`.
- Admin Console (`admin/`): `admin/lib/api.ts`, `admin/lib/use-list.ts`, `admin/lib/use-debounced-value.ts` (новый), `admin/lib/smooth-scroll.ts`, `admin/components/sections/contexts.tsx`, `admin/components/sections/agent-telemetry.tsx` и экраны списков с текстовым поиском.
- Контракты и приватность: 100% обратная совместимость REST/internal API (с исправлением живых дрейфов значений в пользу `@megabrain/contracts`); инвариант двухконтурной приватности сохранён полностью.
