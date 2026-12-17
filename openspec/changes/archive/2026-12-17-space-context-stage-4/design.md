# Design

## Context

См. [proposal.md](./proposal.md). В `megabrain-cortex` уже реализованы:
- `src/modules/tools/platform-tools.ts` с массивом `PLATFORM_CONTEXT_TOOLS` (сейчас 5 инструментов: `context.{search,read,list,save,share}@1`, 16 платформенных инструментов всего) и защитой `platform_tool_immutable` / `platform_tool_protected`;
- `src/modules/runs/runs.service.ts` с `autoAttachApproval(key, risk)`, которая автоматически назначает `'never'` для `read`-инструментов и `'always'` для `write`/`context.share@1`;
- `src/modules/connections/{connections.service.ts,connections.controller.ts,database-wizard.service.ts,toolbox-engines.ts}` + `OutboxService` (`mb.cortex.events`);
- `src/modules/spaces/entities/space-connection.entity.ts` (привязка подключений к Space).

## Goals / Non-Goals

**Goals:**
- Зарегистрировать 6-й платформенный инструмент контекста `context.query@1` в очереди `docs` (`riskClass = 'read'`, `autoAttach = 'client-facing'`, `managedByPlatform = true`) через обратимую миграцию БД.
- Дать runtime чистый и безопасный способ получать метаданные открытых БД-подключений (`GET /internal/v1/connections/databases`) и реактивно узнавать об их изменениях (`connection.catalog_changed` в `mb.cortex.events`).

**Non-Goals:**
- Хранение DDL/таблиц или выполнение `{id}_tables` на стороне Cortex (интроспекция всегда происходит в `megabrain-core`, где находится контур исполнения и `mb_context`).
- UI управления контекстами `/contexts` в Admin Console (Этап 5).

## Decisions

### 1. Регистрация `context.query@1` (`platform-tools.ts` + миграция)
- Импортировать `CONTEXT_QUERY_TOOL_KEY` из `@megabrain/contracts/cortex`.
- Добавить `CONTEXT_QUERY_INPUT_SCHEMA` и `CONTEXT_QUERY_OUTPUT_SCHEMA` (строгий JSON Schema с `sourceType: "file" | "dataset" | "db"`, фильтрами, `groupBy`, `aggregates`, `orderBy`, `limit`, `offset`, `sql`, `query`, `path`, `sheet`, `datasetId`, `connectionId`).
- Добавить запись `context.query@1` в `PLATFORM_CONTEXT_TOOLS` (`queue: 'docs'`, `riskClass: 'read'`, `systemOnly: false`, `autoAttach: 'client-facing'`, `managedByPlatform: true`).
- Создать обратимую идемпотентную миграцию `src/database/migrations/1797800000000-SpaceContextStage4Tools.ts` (`up` вставляет/обновляет `context.query@1` с `ON CONFLICT ("name", "version") DO UPDATE`, `down` удаляет `context.query@1`).

### 2. Внутренний API `GET /internal/v1/connections/databases`
- В `InternalConnectionsController` (`src/modules/connections/connections.controller.ts`) добавить `@Get('databases')` с `@Internal('internal:runtime')` (важно: разместить маршрут `@Get('databases')` **выше** `@Get(':connectionId')`, чтобы Fastify/NestJS не матчил `'databases'` как `:connectionId`!).
- В `ConnectionsService.listOpenDatabases()`:
  - Читает открытые `Connection` с `kind = 'database'` и `status = 'open'`, их `ConnectionTool` и привязки к Space (`SpaceConnection`, если таблица активна).
  - Для каждого подключения вычисляет `tablesTool` (инструмент с суффиксом `_tables`, напр. `${id}_tables`) и `sqlTool` (`${id}_sql`) из фактического списка `ConnectionTool` (или по `TOOLBOX_ENGINES[engine]`), а также `spaceIds: string[]`.
  - Возвращает `{ databases: [{ id, connectionId: "mcp:<id>", title, engine, status, tablesTool, sqlTool, spaceIds }] }` — без `secretRef`, паролей и внутренних URL, только метаданные для планирования интроспекции (runtime при вызове `mcpTool` читает `ConnectionInfo` и секрет из OpenBao стандартным путём).

### 3. Событие `connection.catalog_changed` в `mb.cortex.events`
- В `ConnectionsService` (при `create`/`refreshTools`/`remove` для `c.kind === 'database'`) и `DatabaseWizardService` (при `create`/`update`) и при привязке/отвязке БД в `SpacesService`:
  - Записывать в `outbox` событие `{ type: 'connection.catalog_changed', connectionId: 'mcp:' + id, kind: 'database', action: 'upserted' | 'deleted' }`.
  - Исключать из payload любые пароли, строки подключения и данные таблиц.

## Risks / Trade-offs

- **[Risk] Перекрытие маршрута `@Get(':connectionId')` маршрутом `@Get('databases')`** → Объявляем `@Get('databases')` строго до `@Get(':connectionId')` и покрываем тестом контроллера/сервиса.
- **[Risk] Дублирование событий при создании БД через wizard (сначала `create`, потом `refreshTools`)** → Потребитель в `megabrain-core` идемпотентен по `connectionId`, а дедупликация в воркере сливает повторные события.

## Migration Plan

1. Пересобрать `@megabrain/contracts` в `megabrain-core` с `CONTEXT_QUERY_TOOL_KEY`.
2. Обновить `platform-tools.ts`, добавить миграцию `1797800000000-SpaceContextStage4Tools.ts`, обновить `ConnectionsService` / `InternalConnectionsController` / `DatabaseWizardService` / `SpacesService`.
3. Покрыть unit-тестами (`tools.service.spec.ts`, `runs.service.spec.ts`, `connections.service.spec.ts` / `databases.access.spec.ts`) и прогнать `pnpm lint && pnpm build && pnpm test`.
