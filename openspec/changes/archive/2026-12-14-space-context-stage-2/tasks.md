# Tasks: space-context-stage-2 (megabrain-cortex)

## 1. Синхронизация JSON Schema `context.search@1`

- [x] 1.1 Обновить `CONTEXT_SEARCH_INPUT_SCHEMA` в `src/modules/tools/platform-tools.ts`: привести `properties.modalities.items.enum` к актуальному `ContextModality` (`['text', 'ocr', 'vision', 'summary', 'table_schema', 'db_catalog', 'transcript']`, `maxItems: 7`) и уточнить описание фильтрации по изображениям/сканам и выжимкам тредов; добавить проверку схемы в `src/modules/tools/tools.service.spec.ts` (проверка: `pnpm test -- src/modules/tools/tools.service.spec.ts`).
- [x] 1.2 Добавить обратимую идемпотентную миграцию `src/database/migrations/1797600000000-SpaceContextSearchModalities.ts`, обновляющую `builtin_tool.inputSchema` для `context.search@1` (`up()` выставляет актуальную схему, `down()` возвращает схему этапа 1), и покрыть `up()`/`down()` unit-тестом с моком `QueryRunner` в `src/modules/tools/tools.service.spec.ts` (проверка: `pnpm test -- src/modules/tools/tools.service.spec.ts`).
- [x] 1.3 Прогнать сборку, линтинг и весь набор backend-тестов `megabrain-cortex` (проверка: `pnpm lint && pnpm build && pnpm test`).
