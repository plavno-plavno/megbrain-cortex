# collaborative-spaces Specification

## Purpose

Обеспечивает жизненный цикл совместных рабочих пространств (`Space`), управление участниками и их ролями (`owner`, `editor`, `viewer`), курируемым ростером агентов и MCP-подключений, внутренним API для runtime и событиями отзыва в `mb.cortex.events`.

## ADDED Requirements

### Requirement: Создание и архивирование Space
Пользователь с правом `space:create` или администратор с правом `admin:spaces:manage` SHALL создавать `Space` (`id`, `slug`, `title`, `description`, `owner`, `status = active`, `quotaBytes`), автоматически получая роль `owner` в `SpaceMember`, а `owner` или администратор может изменять метаданные и архивировать Space (концепт spaces 4.1; 6.1).

#### Scenario: Успешное создание Space сотрудником
- **WHEN** пользователь с правом `space:create` создаёт Space с названием «Q4 Launch: Romashka»
- **THEN** создаётся запись `Space` со статусом `active`, уникальным `slug` и запись `SpaceMember` с ролью `owner` для создателя

#### Scenario: Создание без права space:create
- **WHEN** пользователь без права `space:create` и без `admin:spaces:manage` пытается создать Space
- **THEN** API отклоняет запрос с ошибкой `403 Forbidden`

#### Scenario: Архивирование Space
- **WHEN** владелец или администратор архивирует активный Space
- **THEN** статус Space меняется на `archived`, в аудит пишется запись и в `mb.cortex.events` ставится событие `space.archived`

### Requirement: Управление участниками и ролями Space
Владелец Space (`owner`) или администратор с `admin:spaces:manage` SHALL приглашать пользователей клиента в `SpaceMember`, менять их роль (`owner | editor | viewer`) и удалять участников, при этом удаление или понижение последнего `owner` обычной операцией MUST отклоняться (концепт spaces 1; 6.1).

#### Scenario: Приглашение и смена роли участника
- **WHEN** владелец приглашает пользователя с ролью `editor`, а затем переводит его в `viewer`
- **THEN** в `SpaceMember` сохраняется роль `viewer` и в `mb.cortex.events` отправляется `space.member_role_changed`

#### Scenario: Попытка удалить последнего владельца
- **WHEN** владелец пытается удалить себя или сменить свою роль на `editor`, оставаясь единственным `owner` в Space
- **THEN** API отклоняет операцию с ошибкой `409 Conflict`

#### Scenario: Удаление участника из Space
- **WHEN** владелец удаляет участника из `SpaceMember`
- **THEN** участник теряет доступ к Space и в `mb.cortex.events` отправляется `space.member_removed`

### Requirement: Курируемый ростер агентов и подключений Space
Владелец Space или администратор SHALL прикреплять к Space только опубликованных активных агентов (`SpaceAgent`) и подключения (`SpaceConnection` с опциональным списком `allowedTools`) и откреплять их, фиксируя аудит и событие `space.roster_changed` (концепт spaces 6.1; 6.3).

#### Scenario: Прикрепление опубликованного агента и подключения с allowedTools
- **WHEN** владелец добавляет в Space активного опубликованного агента `sales-report` и подключение `erp` с `allowedTools = ["orders.read"]`
- **THEN** записи создаются в `SpaceAgent` и `SpaceConnection`, в аудит пишется изменение и в outbox попадает `space.roster_changed`

#### Scenario: Попытка добавить неопубликованного или остановленного агента
- **WHEN** владелец пытается добавить в Space агента без `currentVersion` или со статусом `stopped`
- **THEN** API отклоняет запрос с ошибкой `409 Conflict` или `422 Unprocessable Entity`

#### Scenario: Открепление агента или подключения
- **WHEN** владелец удаляет агента или подключение из ростера Space
- **THEN** запись удаляется и в `mb.cortex.events` отправляется `space.roster_changed`

### Requirement: Клиентский API пространств для участников
Клиентский API под пользовательским JWT SHALL возвращать участнику список его активных Space, метаданные, список участников и ростер, разрешать `owner` управление составом и ростером, а не-участникам MUST отказывать со статусом `403` (концепт spaces 1; 6.1).

#### Scenario: Чтение Space участником с ролью viewer
- **WHEN** пользователь с ролью `viewer` запрашивает карточку Space, участников и ростер
- **THEN** API возвращает данные Space, но отклоняет попытки изменить ростер, участников или архивировать Space со статусом `403`

#### Scenario: Запрос от пользователя вне Space
- **WHEN** пользователь, не входящий в `SpaceMember`, запрашивает данные Space
- **THEN** API возвращает `403 Forbidden`

### Requirement: Внутренние API Space для runtime и Gateway
Система SHALL предоставлять внутренние маршруты под `TechnicalAccountGuard` (`internal:runtime`): `GET /internal/v1/spaces/:id`, `GET /internal/v1/spaces/:id/members/:userId` (включая короткоживущий space-member токен) и `GET /internal/v1/users/:userId/spaces` (концепт spaces 6.2; 6.3).

#### Scenario: Получение карточки Space и ростера для runtime
- **WHEN** `megabrain-core` запрашивает `GET /internal/v1/spaces/:id` с технической учёткой
- **THEN** cortex возвращает `{ id, tenant, title, status, quotaBytes, agents, connections }` или `404 not_found`

#### Scenario: Проверка членства и выпуск space-member токена для Gateway
- **WHEN** Gateway запрашивает `GET /internal/v1/spaces/:id/members/:userId` для участника активного Space
- **THEN** cortex возвращает `{ spaceId, userId, role, spaceToken }` с подписанным ES256-токеном с `space_id = shared:{id}` и `space_role`
- **AND** для пользователя вне Space возвращает `403 forbidden`, а для несуществующего Space — `404 not_found`

#### Scenario: Список пространств пользователя для клиента через Gateway
- **WHEN** runtime запрашивает `GET /internal/v1/users/:userId/spaces`
- **THEN** cortex возвращает `{ spaces: [{ id, title, role, status }] }` или `404 not_found`, если пользователь не найден

### Requirement: События Space в mb.cortex.events
Изменения членства, ролей, ростера и архивирование Space SHALL в той же транзакции увеличивать версию политики (`pv`), записывать `audit_record` и ставить в `OutboxService` события `space.member_removed`, `space.member_role_changed`, `space.roster_changed` или `space.archived` (концепт spaces 6.3).

#### Scenario: Транзакционность события и роста pv
- **WHEN** происходит архивирование Space или смена роли участника
- **THEN** `pv`, запись `audit_record` и событие в `outbox_event` сохраняются атомарно для последующей доставки в `mb.cortex.events`

### Requirement: Передача владения при отключении владельца
При отключении пользователя через `ShutdownService.disableUser`, владеющего активными Space как единственный `owner`, система SHALL переназначить владение руководителю его департамента (если тот активен) либо пометить Space как требующее передачи (`orphaned = true`), фиксируя действие в аудите и `mb.cortex.events` (концепт spaces 9 п. 7).

#### Scenario: Передача руководителю департамента при отключении владельца
- **WHEN** администратор отключает пользователя `U`, являющегося единственным `owner` активного Space, и в цепочке департаментов `U` есть активный руководитель (`unit-head`)
- **THEN** руководитель становится `owner` этого Space, а в `mb.cortex.events` уходит `space.member_role_changed`

#### Scenario: Пометка осиротевшего Space при отсутствии руководителя
- **WHEN** администратор отключает единственного `owner` Space, у которого нет подходящего активного руководителя департамента
- **THEN** Space помечается флагом `orphaned = true` для последующей передачи в админ-консоли
