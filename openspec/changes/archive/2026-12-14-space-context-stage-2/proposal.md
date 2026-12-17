# Proposal

## Why

На этапе 1 в `megabrain-cortex` была зарегистрирована JSON Schema инструмента `context.search@1` с устаревшим списком `modalities` (`['text', 'image', 'table', 'db', 'thread', 'audio']`), который расходится с фактическим контрактом `ContextModality` в `megabrain-core` (`['text', 'ocr', 'vision', 'summary', 'table_schema', 'db_catalog', 'transcript']`). На этапе 2 (`space-context-stage-2`) агенты начинают активно искать по распознанным изображениям/сканам (`ocr`, `vision`) и фоновым выжимкам тредов (`summary`), поэтому JSON Schema `context.search@1` в реестре `builtin_tool` должна быть синхронизирована с контрактом runtime.

## What Changes

- **Синхронизация JSON Schema `context.search@1` (`tool-registry`):**
  - Обновление `CONTEXT_SEARCH_INPUT_SCHEMA` в `src/modules/tools/platform-tools.ts`: `properties.modalities.items.enum` приводится к актуальному `ContextModality` (`['text', 'ocr', 'vision', 'summary', 'table_schema', 'db_catalog', 'transcript']`, `maxItems: 7`), а описание `query`/`modalities` уточняет фильтрацию по сканам, изображениям и выжимкам тредов.
  - Обратимая идемпотентная TypeORM-миграция `1797600000000-SpaceContextSearchModalities.ts`, обновляющая `builtin_tool.inputSchema` для существующей записи `context.search@1` без затрагивания других инструментов и настроек.
  - Unit-тесты в `src/modules/tools/tools.service.spec.ts` на соответствие `CONTEXT_SEARCH_INPUT_SCHEMA` всем модальностям Stage 2 (`ocr`, `vision`, `summary`).
- **Явно отложено на следующие этапы:**
  - Отдельная настройка `llm.vision_model` не требуется на этапе 2: runtime переиспользует существующие открытые `LlmConnection` (`armada` и vision-модели через `GET /internal/v1/llm-connections`).
  - **Этап 3:** платформенные инструменты `context.save@1` и `context.share@1` (с `approval = always`).
  - **Этап 4:** платформенный инструмент `context.query@1` (очередь `docs`).
  - **Этап 5:** раздел `/contexts` в Admin Console, правила `sensitivity` в `TenantPolicy`, карточка `llm.reranker_model`.
  - **Отложено (Post-MVP):** карточка `llm.stt_model` для аудио (ASR).

## Capabilities

### New Capabilities

_(Новые capability не вводятся.)_

### Modified Capabilities

- `tool-registry`: уточняется требование актуальной JSON Schema входа для `context.search@1` с поддержкой актуальных модальностей `text`, `ocr`, `vision`, `summary`, `table_schema`, `db_catalog`, `transcript`.

## Impact

- **`src/modules/tools/platform-tools.ts`**: обновление `CONTEXT_SEARCH_INPUT_SCHEMA`.
- **`src/database/migrations/1797600000000-SpaceContextSearchModalities.ts`**: обратимая миграция для обновления `builtin_tool.inputSchema` у `context.search@1`.
- **`src/modules/tools/tools.service.spec.ts`**: проверка обновлённой JSON Schema и миграции.
- **Admin Console (`admin/`)**: без изменений на этапе 2.
