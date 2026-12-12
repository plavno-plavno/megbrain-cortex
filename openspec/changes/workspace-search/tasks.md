# Tasks

## 1. Метаданные Spaces для глобального поиска и документация

- [x] 1.1 Расширить `SpacesService.internalListUserSpaces` (`src/modules/spaces/spaces.service.ts`) полями `s."slug"` и `COALESCE(s."description", '') AS "description"`, сохраняя все существующие поля (`id`, `title`, `role`, `status`) и сортировку; проверка: `npx tsc --noEmit && npm run build`.
- [x] 1.2 Добавить e2e-сценарии в `test/e2e/spaces-internal.e2e-spec.ts` на возврат `slug` и `description` (включая `NULL` -> `""`), изоляцию чужих Spaces и сохранение обоих статусов `active`/`archived` в `GET /internal/v1/users/:userId/spaces`; проверка: `npm run test:e2e -- test/e2e/spaces-internal.e2e-spec.ts`.
- [x] 1.3 Зафиксировать в `docs/concept/megabrain-cortex-concept.md` (§2) границу двухуровневой приватности для глобального поиска (метаданные `slug`/`description` в Cortex, индекс контента в `megabrain-core`) и выполнить финальную проверку качества `npm run lint && npm test && openspec validate workspace-search --strict`; проверка: все команды завершаются с кодом `0`.

## Workflow follow-up

- После завершения приёмки сквозного поиска во всех трёх репозиториях выполнить `openspec archive workspace-search`.
