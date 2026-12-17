# Proposal

## Why

На этапе 4 (`space-context-stage-4`) агентам нужен платформенный инструмент структурных запросов `context.query@1` (для файлов XLSX/CSV/TSV через DuckDB/табличный движок, редактируемых `mb_context.datasets` и семантического каталога БД), а воркерам `megabrain-core` — защищённый внутренний метаданный реестр БД-подключений `mcp-toolbox` и реактивное событие `connection.catalog_changed`, чтобы индексировать схемы подключённых БД без хранения паролей и строк БД в Cortex (концепт контекстов §§4, 8, 9.2, 12).

## What Changes

- Регистрация платформенного инструмента `context.query@1` (`queue = 'docs'`, `riskClass = 'read'`, `systemOnly = false`, `autoAttach = 'client-facing'`, `managedByPlatform = true`) в `src/modules/tools/platform-tools.ts` и обратимой идемпотентной миграции `1797800000000-SpaceContextStage4Tools.ts`.
- Новый внутренний эндпоинт `GET /internal/v1/connections/databases` (под `@Internal('internal:runtime')`) в `InternalConnectionsController`, возвращающий список открытых БД-подключений (`id`, `connectionId`, `title`, `engine`, `tablesTool`, `sqlTool`, `spaceIds`) без паролей и секретов.
- Публикация события `connection.catalog_changed` в outbox (`mb.cortex.events`) при создании/обновлении/обновлении инструментов/удалении БД-подключения (и при изменении привязки БД к Space), чтобы `megabrain-core` автоматически актуализировал семантический каталог БД.
- **Отложено на следующие этапы:** раздел `/contexts` в Admin Console, роли кураторов контекстов Департамента/Компании, `Verified`/`expires_at`/`sensitivity` в `TenantPolicy` и карточка `llm.reranker_model` — **Этап 5**; карточка `llm.stt_model` (аудио/ASR) — **Post-MVP**.

## Capabilities

### New Capabilities

### Modified Capabilities
- `tool-registry`: добавление платформенного инструмента `context.query@1` (очередь `docs`, `riskClass = 'read'`, `autoAttach = 'client-facing'`, `managedByPlatform = true`) через обратимую миграцию и защиту от изменения класса риска и блокировки.
- `connection-registry`: служебный реестр метаданных БД `GET /internal/v1/connections/databases` для runtime и публикация события `connection.catalog_changed` в `mb.cortex.events` без секретов и сырых данных БД.

## Impact

- Затронутые модули `megabrain-cortex`: `src/modules/tools/platform-tools.ts`, `src/database/migrations/1797800000000-SpaceContextStage4Tools.ts`, `src/modules/connections/{connections.controller.ts,connections.service.ts,database-wizard.service.ts}`, `src/modules/spaces/spaces.service.ts`.
- Зависимость от `@megabrain/contracts` (после сборки `CONTEXT_QUERY_TOOL_KEY` в `megabrain-core`).
- Двухконтурная приватность сохранена полностью: пароли остаются в OpenBao, а схемы и данные таблиц БД — исключительно в `megabrain-core`.
