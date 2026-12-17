# Spec Delta: tool-registry

## ADDED Requirements

### Requirement: Платформенный инструмент `context.query@1` в очереди `docs`
Система SHALL регистрировать через обратимую миграцию и поддерживать в `builtin_tool` платформенный инструмент `context.query@1` (`queue = 'docs'`, `riskClass = 'read'`, `systemOnly = false`, `autoAttach = 'client-facing'`, `managedByPlatform = true`, `release = 'platform:space-context@1'`) со схемами входа/выхода, защитой `platform_tool_immutable`/`platform_tool_protected` и автоподключением с `approval = 'never'` (концепт контекстов 9.2, концепт cortex 8).

#### Scenario: Наличие `context.query@1` после миграции и автоподключение в клиентский запуск
- **WHEN** применяется миграция `SpaceContextStage4Tools` и runtime запрашивает токен полномочий для клиентского запуска (`clientFacing = true`)
- **THEN** в `builtin_tool` присутствует `context.query@1` (`queue = 'docs'`, `riskClass = 'read'`, `autoAttach = 'client-facing'`, `managedByPlatform = true`)
- **AND** выданный токен полномочий содержит `registry:context.query@1` с `risk = 'read'` и `approval = 'never'`, а для фоновых запусков и `page-builder` он не добавляется

#### Scenario: Защита от изменения класса риска, блокировки и безопасный откат миграции
- **WHEN** администратор пытается изменить `riskClass` у `context.query@1` или добавить его в `tenant_policy.deniedTools`
- **THEN** изменение класса риска отклоняется с `403 platform_tool_immutable`, а блокировка — с `422 platform_tool_protected`
- **AND** повторный запуск или откат (`down`) миграции `SpaceContextStage4Tools` не затрагивает остальные записи `builtin_tool`
