# Design

## Context

Мотивация и полный перечень найденных узких мест зафиксированы в [proposal.md](./proposal.md) и отчёте аудита (`performance-and-duplication-audit.md`, разделы 1.2, 1.4, 2.1). Текущее состояние `megabrain-cortex`:

- `src/config/database.config.ts` вызывает `parseInt(process.env.DATABASE_MAX_CONNECTIONS, 20)`, а `src/database/typeorm-config.service.ts` передаёт в `extra` только блок `ssl`, оставляя драйвер `pg` на дефолтном пуле `max: 10` без явных таймаутов.
- Миграция `1797900000000-SpaceContextStage5Governance.ts` — последняя в `src/database/migrations/`; на горячих таблицах `audit_record`, `agent_run`, `agent_run_event`, `agent_watch`, `usage_daily`, `run_permission_set` и `outbox_event` отсутствуют целевые составные/выраженческие/частичные индексы, а опубликованные `outbox_event` и исторические `quota_usage_entry` никогда не удаляются.
- В `ToolsService.check()` и `ConnectionsService.check()` нет раннего выхода при `refs.length === 0`, из-за чего каждый запуск с пустой частью `refs` читает всю таблицу инструментов вместе с JSONB-схемами. В `RunsService` дублируются чтения `AgentVersion`, `permissionsOfUser`, `tenantPolicy`, а `deptAncestorsOf` сначала читает `User` (где `Department.ancestors` помечено `select: false`) и затем делает второй SQL-запрос. `KeysService` на каждый `sign`/`verify`/`publicKeyFor` заново расшифровывает ключ или экспортирует PEM.
- В `quota-calc.ts` функции `getLocalParts` и `isValidIanaTimezone` инстанцируют `new Intl.DateTimeFormat(...)` при каждом вызове (18–26 раз на один шаг LLM).
- В Admin Console `useList`/`useOne` зависят от `t` (перезапуск запросов при загрузке словаря), фильтры и `agent-telemetry.tsx` не имеют debounce и `AbortController`, `useSmoothScroll` крутит бесконечный `requestAnimationFrame`, а `contexts.tsx` и `llm.service.ts` разошлись с `@megabrain/contracts` по `IndexStatus`, `topN` и `batchSize`.
- Жёсткое ограничение: инвариант двухконтурной приватности (Cortex никогда не хранит, не кэширует и не возвращает текст документов, чанки, сниппеты и векторы).

## Goals / Non-Goals

### Goals
- Устранить голодание пула БД и деградацию запросов на горячих таблицах без изменения бизнес-логики и схем внешних API.
- Сократить лишние SQL-запросы и CPU-накладные расходы на горячих путях `RunsService`, `KeysService` и `quota-calc.ts`.
- Устранить штормы HTTP/SQL-запросов и холостую нагрузку CPU/GPU в Admin Console.
- Убрать живые расхождения контрактов между `megabrain-cortex`, `admin/` и `@megabrain/contracts`.

### Non-Goals
- Рефакторинг `eager: true` каскадов `User`/`Session`, батчевый `UNNEST` в `QuotasService`, батчевый Kafka-инжест, SQL-пагинация `console.controller.ts` и code splitting Admin Console — отложены на Этап 2 (`perf-commonize-stage-2`).
- Унификация Embedding/Reranker и общих инфраструктурных модулей (`VaultModule`, `safe-fetch`, `ZodValidationPipe`, vendored `@megabrain/contracts` в `admin/`) — отложены на Этап 3 (`perf-commonize-stage-3`).

## Decisions

### 1. Разбор настроек пула БД и передача `extra` в `TypeOrmConfigService`
- **Решение:** исправить `parseInt(process.env.DATABASE_MAX_CONNECTIONS, 10)` (с валидацией `@Min(1)` `@Max(1000)` в `EnvironmentVariablesValidator`), добавить опциональные env `DATABASE_IDLE_TIMEOUT_MS` (по умолчанию `30_000`) и `DATABASE_CONNECTION_TIMEOUT_MS` (по умолчанию `5_000`) в `database.config.ts`/`config.type.ts` и передавать `extra: { max, idleTimeoutMillis, connectionTimeoutMillis, ssl }` в `TypeOrmConfigService`.
- **Альтернатива:** жестко задать `max: 50` без конфигурирования таймаутов. Отклонено: на разных стендах (dev/staging/prod, горизонтальное масштабирование) размер пула и таймауты должны управляться через env с безопасными дефолтами.

### 2. Миграция `1798000000000-PerformanceIndexes.ts` и ограниченная очистка `outbox_event` / `quota_usage_entry`
- **Решение:** создать одну обратимую идемпотентную миграцию (`CREATE INDEX IF NOT EXISTS` / `DROP INDEX IF EXISTS`) с 7 целевыми индексами:
  1. `audit_record`: составной индекс `IDX_audit_record_at_id` на `("at" DESC, "id" DESC)` + вспомогательные `IDX_audit_record_action_at ("action", "at" DESC)` и `IDX_audit_record_actor_at ("actor", "at" DESC)` под фильтры `AuditService.list()`.
  2. `agent_run`: выраженческий индекс `IDX_agent_run_tenant_effective_ts` на `(tenant, COALESCE(started_at, updated_at) DESC)`.
  3. `agent_run_event`: `IDX_agent_run_event_run_type` на `(run_id, type)`.
  4. `agent_watch`: `IDX_agent_watch_tenant_user_ref` на `(tenant, user_ref)`.
  5. `usage_daily`: `IDX_usage_daily_tenant_user_day` на `(tenant, user_ref, day DESC)`.
  6. `run_permission_set`: `IDX_run_permission_set_run_id_desc` на `("runId", id DESC)`.
  7. `outbox_event`: частичный индекс `IDX_outbox_event_unpublished` на `("createdAt" ASC, id ASC) WHERE "publishedAt" IS NULL` (и индекс для очистки по `"publishedAt"` / `quota_usage_entry (created_at)`).
  - Для очистки добавить методы батчевого удаления (`DELETE ... WHERE ctid IN (SELECT ctid ... LIMIT $batch)`) с настраиваемыми retention-окнами (по умолчанию `outbox_event`: 7 дней для `"publishedAt" IS NOT NULL`, `quota_usage_entry`: 30 дней по `created_at` — строго больше календарной недели и окна ретраев Temporal, лимит батча `1000` строк) и периодическим запуском через `@nestjs/schedule` / таймер `unref()` (отключаемым в тестах).
- **Альтернатива:** партиционирование по дате (`pg_partman`) или единый `DELETE` без `LIMIT`. Отклонено: партиционирование избыточно на этом этапе и ломает простые миграции TypeORM, а неограниченный `DELETE` блокирует таблицы и раздувает WAL.

### 3. Оптимизация `RunsService`, `ToolsService`/`ConnectionsService` и `KeysService`
- **Решение:**
  - В `ToolsService.check(refs, m)` и `ConnectionsService.check(refs, m)` вставить guard `if (refs.length === 0) return [];` до запроса в БД.
  - В `RunsService`: вынести однозапросный метод чтения предков департамента (`SELECT d.ancestors FROM "user" u JOIN departments d ON d.id = u."departmentId" WHERE u.id = $1`, с совместимым fallback на моки в существующих unit-тестах), прокинуть предзагруженный `AgentVersion` из `published()` в `compute()`, прокинуть `granted` из `admit()` и `tenantPolicy` из `compute()` в `issue()`, чтобы каждый из них загружался максимум 1 раз на транзакцию.
  - В `KeysService`: завести `Map<string, { privateKey?: KeyObject; publicKey: KeyObject; publicPem: string }>` по `kid`, лениво заполняемую при первом обращении и полностью очищаемую при инвалидации `this.cache` (в `rotate`, `ensureActive` и при истечении TTL списка ключей). Добавить метод `publicPemFor(purpose, kid)` для `session-token.ts` и `mcp.service.ts`.
- **Альтернатива:** кэшировать `tenantPolicy` в памяти между запросами. Отклонено для Этапа 1: кэш политик между запросами требует строгой привязки к `pv` и вынесен в Этап 2 вместе с кэшем эффективных прав.

### 4. Кэширование `Intl.DateTimeFormat` в `quota-calc.ts`
- **Решение:** хранить модульный `Map<string, Intl.DateTimeFormat>` (`MAX_TZ_CACHE = 128`) для форматтера `getLocalParts` (использовать его же в `isValidIanaTimezone` — при валидной таймзоне форматтер кладётся в кэш, при ошибке исключение перехватывается и в кэш ничего не попадает; при переполнении сбрасывать старейший ключ).
- **Альтернатива:** подключить стороннюю библиотеку (`luxon`/`date-fns-tz`). Отклонено: `Intl.DateTimeFormat` уже встроен в V8, DST-корректен и при кэшировании по таймзоне даёт нулевые аллокации без новых зависимостей.

### 5. Стабильный `useList`/`useOne`, `AbortController`, `useDebouncedValue(250ms)` и on-demand RAF в Admin Console
- **Решение:**
  - В `admin/lib/api.ts` добавить поддержку `signal?: AbortSignal` в `api<T>(path, opts)`.
  - В `admin/lib/use-list.ts` хранить структурированную ошибку `{ kind: 'api'; message: string } | { kind: 'fallback'; key: string } | null`, переводить fallback-ключ при возврате из хука (`error ? (error.kind === 'api' ? error.message : t(error.key)) : null`), полностью убрать `t` из зависимостей `useCallback`/`useEffect`, создавать `AbortController` на каждый запуск эффекта, отменять предыдущий запрос в cleanup и игнорировать `AbortError`.
  - Создать `admin/lib/use-debounced-value.ts` (`useDebouncedValue<T>(value, delayMs = 250)`) и подключить ко всем текстовым фильтрам списков (`users`, `devices`, `roles`, `agents`, `tools`, `connections`, `audit`, `spaces`, `agent-telemetry`).
  - В `admin/lib/smooth-scroll.ts` убрать безусловный бесконечный цикл `requestAnimationFrame`: запускать RAF-петлю по событиям `wheel`/`touchstart`/`scroll`/программному вызову и останавливать (`raf = 0`), когда `lenis` не анимирует (`!l.isScrolling && Math.abs(l.velocity) < 0.01 && Math.abs(l.targetScroll - l.animatedScroll) < 0.5`).
- **Альтернатива:** мемоизировать `t` в `I18nProvider` через `useRef`. Отклонено как единственное решение: при смене языка локализованный UI действительно должен перерисовываться с новым `t`, а вот сетевые запросы перезапускать нельзя — хранение ключа fallback-ошибки решает корень проблемы.

### 6. Выравнивание `IndexStatus` и границ `topN`/`batchSize`
- **Решение:**
  - В `admin/components/sections/contexts.tsx` заменить тип и switch-маппинг статуса источника на `"queued" | "indexing" | "ready" | "failed" | "deleted"` (проверив словари `admin/lib/i18n/` и тесты `contexts.test.ts`).
  - В `src/modules/llm/llm.service.ts` выровнять `RerankerUpdate.topN` на `.min(1).max(50).default(25)` и `EmbeddingUpdate.batchSize` + `DEFAULT_EMBEDDING_SETTING.batchSize` на `.min(1).max(512).default(64)` в точном соответствии с `megabrain-core/packages/contracts/src/cortex.ts`. При чтении ранее сохранённых строк из `system_setting` с `topN > 50` мягко ограничивать (clamp) до `50` на чтении, чтобы не сломать существующие инсталляции.
- **Альтернатива:** отложить выравнивание до подключения `@megabrain/contracts` `0.2.0` в Этапе 3. Отклонено: это живой продуктивный баг (неверные статусы индексации в UI и несогласованные лимиты валидации), который чинится локально за минуты.

## Risks / Trade-offs

- **[Увеличение `extra.max` до 100 при множестве реплик Cortex может приблизить число соединений к `max_connections` PostgreSQL]** → Значение `DATABASE_MAX_CONNECTIONS` остаётся конфигурируемым через env, а `idleTimeoutMillis = 30_000` освобождает простаивающие соединения; в документации деплоя фиксируется рекомендация подбирать `DATABASE_MAX_CONNECTIONS` с учётом числа реплик.
- **[Построение 7 индексов в обычной транзакции TypeORM кратковременно блокирует запись на больших таблицах]** → Миграция использует идемпотентный `CREATE INDEX IF NOT EXISTS`, выполняется в окне деплоя и сопровождается обратимым `down`; таблицы Cortex имеют умеренный размер, а последующая батчевая очистка `outbox_event` и `quota_usage_entry` не даёт им бесконтрольно расти.
- **[Очистка `quota_usage_entry` слишком рано может нарушить идемпотентность ретрая Temporal]** → Минимальное окно хранения `quota_usage_entry` задаётся `30` дней (многократно превышает максимальную длительность ретрая шага и календарную неделю) и не допускает установки ниже `7` дней.
- **[Существующие Jest-тесты `RunsService` используют упрощённые моки `EntityManager` без `query` или `AgentVersion`]** → Сохранить аккуратную совместимость с передачей уже загруженных объектов и корректно обновить моки в `runs.service.spec.ts` / `tools.service.spec.ts` / `connections.service.spec.ts`.
- **[Остановка RAF в `useSmoothScroll` может пропустить программный скролл через `lenis.current.scrollTo(...)`]** → Обернуть запуск RAF на `lenis.on('scroll', ...)` и на DOM-события ввода (`wheel`, `touchmove`, `keydown`), а также перехватывать вызов `scrollTo` через хелпер/обёртку.

## Migration Plan

1. Применить обновления конфигурации БД (`database.config.ts`, `typeorm-config.service.ts`) и прогнать миграцию `npm run migration:run` (`1798000000000-PerformanceIndexes.ts`).
2. Развернуть обновлённый backend Cortex и Admin Console (изменения полностью обратно совместимы по wire-формату, кроме исправления невалидных значений `topN > 50` и битых статусов `"processing"|"error"`).
3. Откат: при необходимости откатить миграцию через `npm run migration:revert` (удалит только добавленные индексы без потери данных) и вернуть предыдущую сборку приложения.
