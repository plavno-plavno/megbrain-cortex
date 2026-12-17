# Tasks

## 1. Реестр инструментов и миграция БД (`tool-registry`)

- [x] 1.1 После сборки обновлённого `@megabrain/contracts` обновить `src/modules/tools/platform-tools.ts`: добавить `CONTEXT_SAVE_INPUT_SCHEMA`/`OUTPUT_SCHEMA`, `CONTEXT_SHARE_INPUT_SCHEMA`/`OUTPUT_SCHEMA`, поле `contextIds` в `CONTEXT_SEARCH_INPUT_SCHEMA`, и записи `context.save@1` и `context.share@1` (`queue: 'space'`, `riskClass: 'write'`, `systemOnly: false`, `autoAttach: 'client-facing'`, `managedByPlatform: true`) в `PLATFORM_CONTEXT_TOOLS`. Проверка: unit-тесты в `src/modules/tools/tools.service.spec.ts` на схемы, защиту `403 platform_tool_immutable`, `422 platform_tool_protected` и исключение из каталога ролей (`pnpm test -- tools.service.spec.ts`).
- [x] 1.2 Создать обратимую идемпотентную миграцию `src/database/migrations/1797700000000-SpaceContextStage3Tools.ts` (`up` сидирует `context.save@1` и `context.share@1` и обновляет `input_schema` для `context.search@1`; `down` удаляет `context.save@1`/`context.share@1` и откатывает схему `context.search@1` этапа 2). Проверка: unit-тест `up`/`down` с mock `QueryRunner` в `src/modules/tools/tools.service.spec.ts` (`pnpm test -- tools.service.spec.ts`).

## 2. Политика согласования автоподключаемых инструментов (`run-authorization`)

- [x] 2.1 Реализовать в `src/modules/runs/runs.service.ts` функцию `autoAttachApproval(key, risk)` (`context.share@1` → всегда `'always'`, остальные `eligibleAutoAttach` → `defaultApproval(risk)`) и применить её в `RunsService.compute` вместо захардкоженного `'never'`. Проверка: unit-тесты в `src/modules/runs/runs.service.spec.ts` на выдачу `approval: 'always'` для `context.save@1` и `context.share@1`, невозможность ослабления через `AgentSpec`, сохранение `approval: 'never'` для `read`-инструментов и изоляцию фоновых запусков и `page-builder` (`pnpm test -- runs.service.spec.ts`).

## 3. Финальная верификация `megabrain-cortex`

- [x] 3.1 Выполнить полную проверку `megabrain-cortex`: `pnpm lint`, `pnpm build` и `pnpm test`. Проверка: нулевой код выхода всех трёх команд и 100% прохождение всех Jest test suites без регрессий.

## Workflow follow-up

- После реализации и верификации этапа 3 во всех трёх репозиториях синхронизировать delta-спеки и заархивировать `space-context-stage-3`.
