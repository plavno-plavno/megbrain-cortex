# tool-registry Specification

## Purpose

Реестр встроенных инструментов фиксирует, какой код инструментов доступен в воркерах платформы, в каких версиях и с каким классом риска. По нему валидируются спеки агентов и рассчитываются права запуска.

## Requirements

### Requirement: Запись встроенного инструмента
Система SHALL хранить для каждого встроенного инструмента имя, версию, класс очереди и класс риска; пара «имя и версия» MUST быть уникальной (концепт cortex 8, концепт megabrain2 7.1).

#### Scenario: Ссылка из спеки
- **WHEN** спека агента ссылается на `registry:web.fetch@1`
- **THEN** валидация находит в реестре инструмент `web.fetch` версии 1

#### Scenario: Две версии одного инструмента
- **WHEN** в реестре зарегистрированы `doc.parse@1` и `doc.parse@2`
- **THEN** обе записи существуют одновременно и доступны для ссылок из спек

### Requirement: Пополнение при релизе воркеров
Система SHALL принимать регистрацию инструментов от релиза воркеров через служебный API. Повторная регистрация той же пары «имя и версия» с теми же данными MUST быть безопасной и не создавать дубль (концепт cortex 8).

#### Scenario: Релиз с новым инструментом
- **WHEN** релиз воркеров регистрирует инструмент, которого нет в реестре
- **THEN** в реестре появляется запись с его именем, версией и классом очереди

#### Scenario: Повторный релиз
- **WHEN** тот же релиз регистрирует свои инструменты второй раз
- **THEN** состав реестра не меняется и запрос завершается успехом

#### Scenario: Конфликт версии
- **WHEN** регистрируется существующая пара «имя и версия» с другим классом очереди
- **THEN** cortex отклоняет регистрацию и прежняя запись остаётся без изменений

### Requirement: Класс риска инструмента
Система SHALL относить каждый встроенный инструмент к одному из классов риска: чтение, запись, внешняя отправка, необратимое. Класс назначает администратор клиента (концепт cortex 4.4).

#### Scenario: Изменение класса
- **WHEN** администратор меняет класс риска инструмента с «чтение» на «запись»
- **THEN** расчёты прав запуска, выполненные после изменения, используют новый класс

#### Scenario: Недопустимый класс
- **WHEN** приходит запрос присвоить инструменту класс вне перечисленных четырёх
- **THEN** cortex отклоняет запрос

### Requirement: Инструмент без класса риска недоступен
Система MUST NOT включать встроенный инструмент в права запуска и принимать ссылку на него при валидации спеки, пока ему не присвоен класс риска (концепт cortex 8).

#### Scenario: Только что зарегистрированный инструмент
- **WHEN** релиз зарегистрировал инструмент без класса риска и спека агента ссылается на него
- **THEN** валидация спеки отклоняет её с указанием, что инструмент ещё не допущен

### Requirement: Право на встроенный инструмент
Система SHALL считать встроенный инструмент доступным пользователю только при наличии у него права `tool:use:{toolId}` (концепт cortex 4.1).

#### Scenario: Нет права на инструмент
- **WHEN** у пользователя нет права `tool:use` на инструмент из спеки запускаемого агента
- **THEN** инструмент не попадает в права этого запуска

### Requirement: Платформенные инструменты контекста (`context.*@1`)
Система SHALL регистрировать через обратимую идемпотентную миграцию и поддерживать в `builtin_tool` три платформенных инструмента работы с контекстом: `context.search@1`, `context.read@1` и `context.list@1`, каждый со свойствами `queue = 'space'`, `riskClass = 'read'`, `systemOnly = false`, `autoAttach = 'client-facing'`, `managedByPlatform = true`, `release = 'platform:space-context@1'` и актуальными JSON Schema входа и выхода (концепт контекстов 9.2, концепт cortex 8).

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

### Requirement: Синхронизация модальностей в JSON Schema `context.search@1`
JSON Schema входа инструмента `context.search@1` в реестре `builtin_tool` SHALL допускать в поле `modalities` полный актуальный набор модальностей контракта контекста (`text`, `ocr`, `vision`, `summary`, `table_schema`, `db_catalog`, `transcript`) и обновляться через обратимую идемпотентную миграцию БД без изменения прав доступа или других инструментов (концепт контекстов 8, 9.2).

#### Scenario: Схема `context.search@1` содержит модальности этапа 2
- **WHEN** применяются миграции БД cortex и запрашивается описание встроенного инструмента `context.search@1`
- **THEN** `inputSchema.properties.modalities.items.enum` содержит `text`, `ocr`, `vision`, `summary`, `table_schema`, `db_catalog`, `transcript` (и `maxItems: 7`)

#### Scenario: Повторный запуск миграции и откат безопасны
- **WHEN** миграция `SpaceContextSearchModalities` применяется повторно или откатывается (`down`)
- **THEN** остальные поля `context.search@1` (`queue = 'space'`, `riskClass = 'read'`, `autoAttach = 'client-facing'`, `managedByPlatform = true`) и прочие записи `builtin_tool` остаются нетронутыми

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
