# Spec Delta: tool-registry

## ADDED Requirements

### Requirement: Синхронизация модальностей в JSON Schema `context.search@1`
JSON Schema входа инструмента `context.search@1` в реестре `builtin_tool` SHALL допускать в поле `modalities` полный актуальный набор модальностей контракта контекста (`text`, `ocr`, `vision`, `summary`, `table_schema`, `db_catalog`, `transcript`) и обновляться через обратимую идемпотентную миграцию БД без изменения прав доступа или других инструментов (концепт контекстов 8, 9.2).

#### Scenario: Схема `context.search@1` содержит модальности этапа 2
- **WHEN** применяются миграции БД cortex и запрашивается описание встроенного инструмента `context.search@1`
- **THEN** `inputSchema.properties.modalities.items.enum` содержит `text`, `ocr`, `vision`, `summary`, `table_schema`, `db_catalog`, `transcript` (и `maxItems: 7`)

#### Scenario: Повторный запуск миграции и откат безопасны
- **WHEN** миграция `SpaceContextSearchModalities` применяется повторно или откатывается (`down`)
- **THEN** остальные поля `context.search@1` (`queue = 'space'`, `riskClass = 'read'`, `autoAttach = 'client-facing'`, `managedByPlatform = true`) и прочие записи `builtin_tool` остаются нетронутыми
