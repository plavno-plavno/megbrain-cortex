# Spec Delta: tool-registry

## ADDED Requirements

### Requirement: Платформенные инструменты `context.save@1`, `context.share@1` и фильтр `contextIds` в `context.search@1`
Система SHALL регистрировать через обратимую идемпотентную миграцию и поддерживать в `builtin_tool` платформенные инструменты `context.save@1` и `context.share@1` со свойствами `queue = 'space'`, `riskClass = 'write'`, `systemOnly = false`, `autoAttach = 'client-facing'`, `managedByPlatform = true`, `release = 'platform:space-context@1'` и JSON Schema входа/выхода, а также добавить опциональное поле `contextIds` в JSON Schema `context.search@1` (концепт контекстов 9.2, концепт cortex 8).

#### Scenario: Наличие `context.save@1` и `context.share@1` и поля `contextIds` после миграции
- **WHEN** применяется миграция `SpaceContextStage3Tools`
- **THEN** в `builtin_tool` существуют записи `context.save@1` и `context.share@1` с `queue = 'space'`, `riskClass = 'write'`, `autoAttach = 'client-facing'` и `managedByPlatform = true`
- **AND** `context.search@1` допускает опциональный массив строк `contextIds` (до 20 элементов)

#### Scenario: Защита от изменения класса риска, блокировки политикой и ручного назначения ролям
- **WHEN** администратор пытается изменить `riskClass` у `context.save@1` или `context.share@1`, добавить их в `tenant_policy.deniedTools` либо запрашивает каталог прав ролей
- **THEN** изменение класса риска отклоняется с `403 platform_tool_immutable`, добавление в `deniedTools` отклоняется с `422 platform_tool_protected`, а в каталоге прав ролей они не требуют ручного гранта `tool:use:*`

#### Scenario: Повторный запуск миграции и откат безопасны
- **WHEN** миграция `SpaceContextStage3Tools` применяется повторно или откатывается (`down`)
- **THEN** остальные записи `builtin_tool` (включая `context.{search,read,list}@1`, `doc.*@1` и `page.*@1`) не повреждаются, а повторная регистрация воркерами через `POST /internal/v1/tools` завершается как `unchanged`
