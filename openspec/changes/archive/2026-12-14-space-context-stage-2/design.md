# Design: space-context-stage-2 (megabrain-cortex)

## Context

См. `proposal.md` (Why). На этапе 1 в `src/modules/tools/platform-tools.ts` был добавлен `CONTEXT_SEARCH_INPUT_SCHEMA` с `modalities.items.enum = ['text', 'image', 'table', 'db', 'thread', 'audio']`, тогда как в `megabrain-core/packages/contracts/src/context.ts` канонический `ContextModality` задан как `['text', 'transcript', 'ocr', 'vision', 'table_schema', 'db_catalog', 'summary']`.

## Goals / Non-Goals

**Goals:**
- Привести `CONTEXT_SEARCH_INPUT_SCHEMA` в `platform-tools.ts` и запись `builtin_tool` для `context.search@1` в полное соответствие с `ContextModality` из `megabrain-core`.
- Сохранить полную обратимость и идемпотентность миграций TypeORM.

**Non-Goals:**
- Изменение `LlmConnection` / добавление карточки `llm.vision_model` (runtime переиспользует существующие открытые `LlmConnection` через `GET /internal/v1/llm-connections`).
- Изменения Admin Console (`admin/`).

## Decisions

### 1. Отдельная обратимая миграция для обновления `inputSchema` у `context.search@1`
- **Решение:** Оставить уже выпущенную миграцию `1797500000000-SpaceContextTools.ts` (использующую константу `PLATFORM_CONTEXT_TOOLS` при чистой установке) и добавить новую миграцию `1797600000000-SpaceContextSearchModalities.ts`, выполняющую `UPDATE "builtin_tool" SET "inputSchema" = $1::jsonb, "updatedAt" = now() WHERE "name" = 'context.search' AND "version" = 1`. В `down()` восстанавливается предыдущая JSON Schema этапа 1.
- **Альтернативы:**
  - *Править только `platform-tools.ts` без новой миграции:* отклонено, так как уже развёрнутые инсталляции, прошедшие `1797500000000-SpaceContextTools`, не получат обновлённый `inputSchema` в БД.

## Risks / Trade-offs

- **[Расхождение порядка или состава enum между `megabrain-core` и `megabrain-cortex`]** → Закрепить точный набор из 7 значений (`text`, `ocr`, `vision`, `summary`, `table_schema`, `db_catalog`, `transcript`, `maxItems: 7`) в `platform-tools.ts` и unit-тесте `tools.service.spec.ts`.

## Migration Plan

- Накатить миграцию `1797600000000-SpaceContextSearchModalities.ts` в рамках обычного деплоя Cortex (`pnpm migration:run`).
- При откате `pnpm migration:revert` безопасно возвращает прежний `inputSchema` для `context.search@1` без удаления инструмента.
