# tool-registry Specification (Delta)

## ADDED Requirements

### Requirement: Платформенные инструменты контекста (`context.*@1`)
Система SHALL регистрировать через обратимую идемпотентную миграцию и поддерживать в `builtin_tool` три платформенных инструмента работы с контекстом: `context.search@1`, `context.read@1` и `context.list@1`, каждый со свойствами `queue = 'space'`, `riskClass = 'read'`, `systemOnly = false`, `autoAttach = 'client-facing'`, `managedByPlatform = true`, `release = 'platform:space-context@1'` и актуальными JSON Schema входа и выхода.

#### Scenario: Наличие платформенных инструментов после миграции
- **WHEN** применяются миграции БД cortex
- **THEN** в `builtin_tool` существуют записи `context.search@1`, `context.read@1` и `context.list@1` с `queue = 'space'`, `riskClass = 'read'`, `autoAttach = 'client-facing'` и `managedByPlatform = true`

#### Scenario: Идемпотентная повторная регистрация воркерами
- **WHEN** релиз воркеров `megabrain-core` вызывает `POST /internal/v1/tools` с `context.search@1`, `context.read@1` и `context.list@1` в очереди `space`
- **THEN** регистрация завершается успешно (`unchanged`) с сохранением флагов `managedByPlatform`, `autoAttach` и `riskClass = 'read'`
- **AND** попытка зарегистрировать любой из них в другой очереди отклоняется с `409 tool_conflict`

#### Scenario: Защита от изменения класса риска и блокировки политикой
- **WHEN** администратор пытается изменить класс риска `context.search@1`, `context.read@1` или `context.list@1` через `PUT /api/v1/tools/:name/:version/risk-class`
- **THEN** cortex отклоняет запрос с `403 platform_tool_immutable`
- **WHEN** администратор пытается добавить любой из `context.*@1` (по ключу, имени, с префиксом `registry:` или маской `context.*`) в `tenant_policy.deniedTools`
- **THEN** cortex отклоняет запрос с `422 platform_tool_protected`

#### Scenario: Исключение из ручного назначения на роли
- **WHEN** консоль запрашивает каталог прав ролей (`/api/v1/admin/permission-catalog`)
- **THEN** `context.search@1`, `context.read@1` и `context.list@1` не требуют ручного гранта `tool:use:*` и не предлагаются для ручного назначения ролям
