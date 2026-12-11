# run-authorization Delta Specification

## MODIFIED Requirements

### Requirement: Содержимое токена полномочий
Токен полномочий SHALL содержать издателя, идентификатор запуска, клиента, пользователя, агента с версией, разрешённые инструменты реестра и подключений с политикой согласования (`approval`) и классом риска каждого, лимиты, версию политики и время истечения, а при делегировании системному агенту — опциональные claims `can_run_agents` и `space_access` (концепт cortex 5, 6.6).

#### Scenario: Токен для запуска агента
- **WHEN** выдан токен для запуска `supplier-monitor` версии 7 от имени `user:42` клиента `acme`
- **THEN** в токене указаны эти клиент, пользователь и агент с версией
- **AND** перечислены разрешённые инструменты по источникам, политика согласования (`approval`) и класс риска каждого, лимиты, версия политики и срок

#### Scenario: Секреты не попадают в токен
- **WHEN** в права запуска входит инструмент подключения
- **THEN** токен не содержит ни значения секрета подключения, ни ссылки на него

#### Scenario: Claims делегирования и области данных
- **WHEN** клиентский запуск получает автоподключённый `page.create@1`, а затем делегирует дочерний запуск `page-builder` с источниками `["docs/q3.csv"]`
- **THEN** токен родительского запуска содержит `can_run_agents` со значением `page-builder`
- **AND** дочерний токен `page-builder` содержит `space_access` с `read: ["docs/q3.csv"]` и `writePrefix: "artifacts/page-builder/{runId}/"`

## ADDED Requirements

### Requirement: Автоподключение page.create для клиентских запусков
При выдаче, продлении и обновлении токена полномочий для клиентского запуска (`clientFacing = true`, либо личного `harness` / запуска в Space при отсутствии явного флага), который не является системным агентом `page-builder`, система SHALL автоматически включать `page.create@1` (`approval: never`, `risk: read`) и `page-builder` в `can_run_agents`, пока `page-builder` активен (концепт cortex 4.3, 5, 6.6).

#### Scenario: Личный harness, агент каталога и тред Space
- **WHEN** runtime запрашивает токен для `harness`, агента каталога с `clientFacing = true` или агента в треде Space (`spaceId` задан, `clientFacing` не `false`), и `page-builder` активен
- **THEN** в эффективном наборе инструментов токена присутствует `page.create@1` (`approval: never`, `risk: read`) даже без упоминания его в спеке агента и без права `tool:use:page.create`
- **AND** claim `can_run_agents` включает `page-builder`

#### Scenario: Не-клиентский запуск (watch, CI, headless)
- **WHEN** runtime запрашивает токен для фонового наблюдения, CI или headless-запуска с `clientFacing = false` (либо обычного farm-агента без `clientFacing = true` и без `spaceId`)
- **THEN** `page.create@1` отсутствует в правах запуска и `page-builder` не добавляется в `can_run_agents`

#### Scenario: Сам page-builder не получает page.create
- **WHEN** выдаётся токен для агента `page-builder` (независимо от значения `clientFacing`)
- **THEN** `page.create@1` отсутствует в правах запуска и `can_run_agents` не содержит `page-builder`

#### Scenario: Сохранение признака clientFacing при продлении
- **WHEN** клиентский запуск продлевает токен через `POST /internal/v1/runs/{runId}/renew` или обновляет версию через `/upgrade`
- **THEN** cortex использует сохранённый в `run_grant` признак `clientFacing` и пересчитывает наличие `page.create@1` по актуальному статусу `page-builder`

### Requirement: Валидация делегированного запуска page-builder
При авторизации дочернего запуска `page-builder` с `parentRunId` система MUST проверить, что родительский запуск принадлежит тому же пользователю, сам не является `page-builder`, имеет `page.create@1` в актуальном наборе прав, а `page-builder` активен. В Space дочерний запуск наследует `spaceId` родителя и проверяет активный Space и роль `owner` или `editor` без требования записи `page-builder` в `SpaceAgent` (концепт cortex 5, 6.4, 6.6).

#### Scenario: Успешная авторизация дочернего запуска от разрешённого родителя
- **WHEN** `page.create` запрашивает `POST /internal/v1/runs` для `page-builder` с `parentRunId` клиентского запуска того же пользователя, у которого в правах есть `page.create@1`
- **THEN** cortex выдаёт дочерний токен полномочий для `page-builder` без требования ручного права `agent:run:page-builder`

#### Scenario: Родитель без права page.create или чужой родитель
- **WHEN** `POST /internal/v1/runs` для `page-builder` указывает `parentRunId` headless-запуска без `page.create@1` либо запуска другого пользователя
- **THEN** cortex отказывает с кодом `403 forbidden` или `404 not_found`

#### Scenario: Попытка рекурсивного вызова page-builder
- **WHEN** `POST /internal/v1/runs` для `page-builder` указывает `parentRunId`, принадлежащий другому запуску `page-builder`
- **THEN** cortex отказывает с кодом `403 forbidden`

#### Scenario: Некорректный путь в dataSources или подмена spaceId
- **WHEN** запрос дочернего запуска `page-builder` передаёт путь с `..`, ведущим `/` или префиксом `.derived/` в `dataSources`, либо `spaceId`, отличный от `parent.spaceId`
- **THEN** cortex отказывает с кодом `400 invalid_request` или `403 forbidden`

#### Scenario: Неделегированный headless-запуск page-builder
- **WHEN** `POST /internal/v1/runs` для `page-builder` приходит без `parentRunId` и с `clientFacing = false` (или без `clientFacing = true`)
- **THEN** cortex отказывает с кодом `403 forbidden`

### Requirement: Суженный набор прав и доступа для page-builder
Для делегированного `page-builder` система SHALL обходить пересечение с родителем (`narrowToParent`) и выдавать ровно 7 его системных инструментов `page.*@1` (`risk: read`, `approval: never`; runtime добавляет `skill.load`, `image.analyze`), MUST NOT выдавать `page.create@1`, `space.save_artifact@1`, `fs.*`/`device`, `mcp:*`, `web.fetch`, и SHALL ограничивать `space_access` чтением `dataSources` и записью в `artifacts/page-builder/{runId}/` (концепт cortex 4.3, 5, 6.6; megabrain2 11.5.1).

#### Scenario: Инструменты и изоляция дочернего токена без пересечения с родителем
- **WHEN** родительский запуск с `fs.read@1`, `web.fetch@1`, `mcp:erp/stock.get` и `page.create@1` (без `page.*` и `space.*`) делегирует `page-builder` с `dataSources = ["docs/sales.csv"]`
- **THEN** дочерний токен содержит ровно 7 низкоуровневых инструментов `page.*@1` (`approval: never`, `risk: read`) без пересечения с инструментами родителя
- **AND** в токене отсутствуют `page.create@1`, `space.save_artifact@1`, `fs.read@1`, `web.fetch@1` и `mcp:erp/stock.get`
- **AND** `space_access` равен `{ read: ["docs/sales.csv"], writePrefix: "artifacts/page-builder/{runId}/" }`

#### Scenario: Суженный токен page-builder в совместном Space
- **WHEN** агент в Space `spc_01` (роль пользователя `editor`) делегирует запуск `page-builder` с `spaceId = "spc_01"` и пустым списком `dataSources`
- **THEN** дочерний токен содержит `space_id = "shared:spc_01"`, `space_role = "agent"` и `space_access = { read: [], writePrefix: "artifacts/page-builder/{runId}/" }`

#### Scenario: Сохранение суженной области при продлении токена
- **WHEN** дочерний запуск `page-builder` продлевает токен через `POST /internal/v1/runs/{runId}/renew`
- **THEN** новый токен сохраняет тот же список `space_access.read` из `run_grant` и `writePrefix`, а при остановке `page-builder` продление отклоняется с `403 agent_stopped`
