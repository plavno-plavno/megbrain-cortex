# Tasks

## 1. Реестр инструментов и миграция БД (`tool-registry`)

- [x] 1.1 После сборки обновлённого `@megabrain/contracts` обновить `src/modules/tools/platform-tools.ts`: добавить `CONTEXT_QUERY_INPUT_SCHEMA`/`OUTPUT_SCHEMA` и запись `context.query@1` (`queue: 'docs'`, `riskClass: 'read'`, `systemOnly: false`, `autoAttach: 'client-facing'`, `managedByPlatform: true`) в `PLATFORM_CONTEXT_TOOLS`. Проверка: unit-тесты в `src/modules/tools/tools.service.spec.ts` и `src/modules/runs/runs.service.spec.ts` (`pnpm test -- tools.service.spec.ts runs.service.spec.ts`).
- [x] 1.2 Создать обратимую идемпотентную миграцию `src/database/migrations/1797800000000-SpaceContextStage4Tools.ts` (`up` сидирует `context.query@1`, `down` удаляет `context.query@1`). Проверка: unit-тест `up`/`down` с mock `QueryRunner` в `src/modules/tools/tools.service.spec.ts`.

## 2. Служебный реестр БД и событие `connection.catalog_changed` (`connection-registry`)

- [x] 2.1 Добавить `listOpenDatabases()` в `src/modules/connections/connections.service.ts` и маршрут `GET /internal/v1/connections/databases` (`@Internal('internal:runtime')`, строго до `@Get(':connectionId')`) в `src/modules/connections/connections.controller.ts` — возвращать `{ databases: [{ id, connectionId, title, engine, status, tablesTool, sqlTool, spaceIds }] }` без паролей и секретов. Проверка: unit-тесты в `src/modules/connections/connections.catalog.spec.ts`.
- [x] 2.2 Публиковать событие `connection.catalog_changed` (`{ type: 'connection.catalog_changed', connectionId, kind: 'database', action: 'upserted' | 'deleted' }`) в outbox при создании/обновлении/обновлении инструментов/удалении БД-подключения в `connections.service.ts` / `database-wizard.service.ts` и при изменении привязки БД к Space в `spaces.service.ts`. Проверка: unit-тесты в `src/modules/connections/connections.catalog.spec.ts` и `src/modules/spaces/spaces.service.spec.ts`.

## 3. Финальная верификация `megabrain-cortex`

- [x] 3.1 Выполнить полную проверку `megabrain-cortex`: `pnpm lint`, `pnpm build` и `pnpm test`. Проверка: нулевой код выхода всех трёх команд и 100% прохождение всех Jest test suites без регрессий.

## Workflow follow-up

- После реализации и верификации этапа 4 во всех трёх репозиториях синхронизировать delta-спеки и заархивировать `space-context-stage-4`.
