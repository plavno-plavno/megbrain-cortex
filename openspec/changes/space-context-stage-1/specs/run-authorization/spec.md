# run-authorization Specification (Delta)

## ADDED Requirements

### Requirement: Автоподключение инструментов контекста для клиентских запусков
При авторизации несистемного клиентского запуска (`resolveClientFacing === true`) система SHALL автоматически включать активные платформенные инструменты `context.search@1`, `context.read@1` и `context.list@1` в права запуска с `risk = 'read'` и `approval = 'never'` без требования явного перечисления в `AgentSpec` или ручного гранта `tool:use:*`. Для фоновых/headless-запусков (`clientFacing = false`) и системного агента `page-builder` инструменты `context.*` MUST NOT добавляться в токен.

#### Scenario: Личный диалог или запуск агента в Space
- **WHEN** runtime запрашивает токен для личного `harness` или агента в Space (`clientFacing = true`)
- **THEN** в разрешённых инструментах токена присутствуют `registry:context.search@1`, `registry:context.read@1` и `registry:context.list@1` с `risk = 'read'` и `approval = 'never'`

#### Scenario: Фоновый запуск без пользовательского интерфейса
- **WHEN** runtime запрашивает токен с `clientFacing = false` и в спеке агента нет `context.*`
- **THEN** инструменты `context.*@1` не добавляются автоматически

#### Scenario: Изоляция системного агента `page-builder`
- **WHEN** runtime запрашивает токен для системного агента `page-builder`
- **THEN** ни один инструмент с префиксом `context.` не попадает в токен полномочий

### Requirement: Передача цепочки департаментов (`dept_ancestors`) в токене полномочий
При выпуске и продлении токена полномочий (`POST /internal/v1/runs`, `POST /internal/v1/runs/:runId/renew`, `POST /internal/v1/runs/:runId/upgrade`) система SHALL включать в claims опциональное поле `dept_ancestors` — упорядоченный массив числовых ID департаментов пользователя (от корня до его текущего отдела из `Department.ancestors[]`), если пользователь состоит в активном департаменте.

#### Scenario: Пользователь состоит в подразделении дерева оргструктуры
- **WHEN** пользователь принадлежит отделу с `ancestors = [1, 4, 12]` и runtime запрашивает токен полномочий
- **THEN** подписанный JWT содержит claim `dept_ancestors: [1, 4, 12]`

#### Scenario: Пользователь не привязан к департаменту
- **WHEN** у пользователя `departmentId = null`
- **THEN** поле `dept_ancestors` опускается (или передаётся пустым массивом) без ошибки авторизации
