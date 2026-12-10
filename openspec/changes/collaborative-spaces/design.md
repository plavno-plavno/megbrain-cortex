# Design: collaborative-spaces

## Context

Мотивация и границы этапа 1 MVP описаны в [proposal.md](./proposal.md). В `megabrain-cortex` уже есть:
- модели `User`, `Department` (с `ancestors: number[]` и `parent`), `Agent` (`status`, `currentVersion`), `Connection` (`status`, `authMode`) и `BuiltinTool` (`queue`);
- `RunsService` (`src/modules/runs/runs.service.ts`) и сущности `RunGrant`, `RunPermissionSet`, `TenantPolicy`;
- `OutboxService` (`src/modules/outbox/outbox.service.ts`), `PolicyVersionService`, `KeysService` (ES256 подпись токенов), `AuditService`, `ShutdownService` (`src/modules/shutdown/shutdown.service.ts`) и `TechnicalAccountGuard` (`@Internal('internal:runtime')`);
- консоль `admin/` с динамическим меню по `@Permission` (`admin/components/console.tsx`).

## Goals / Non-Goals

**Goals:**
- Реализовать доменную модель `Space` и управление ею в `megabrain-cortex` для этапа 1 MVP (участники-пользователи, курируемый ростер агентов и подключений, клиентские и админские маршруты).
- Обеспечить внутренние API для `megabrain-core` Gateway/Workers и немедленную доставку событий `space.*` в `mb.cortex.events`.
- Гарантировать закон пересечения `AgentSpec ∩ User authz_grant ∩ SpaceConnection (+ allowedTools) ∩ Admitted \ TenantPolicy.deniedTools` и изоляцию локальных инструментов `fs.*` / `queue === 'device'` в `RunsService`.
- Исключить «бесхозные» Space при увольнении/отключении владельца в `ShutdownService.disableUser`.

**Non-Goals:**
- Членство департаментов (`subjectType: 'department'`), режим Compare, Pinned Outcomes, Collections/Datasets, `spaceReadInTurn`, `mb.space.events`, legal hold (этапы 2–3).
- Изменения кода `megabrain-core` (`SpaceThreadWorkflow`, `@megabrain/space` RLS, Gateway) и `megabrain-client` — здесь фиксируется только совместимость контракта cortex ↔ core.

## Decisions

### 1. Сущности Postgres (`src/modules/spaces/entities/`)
- **`Space` (`space`)**:
  - `id`: `varchar(64)` PK формата `spc_<ulid/uuid-hex>` (генерируется сервером при создании);
  - `tenant`: `varchar(64)` (из `cortex.tenant`);
  - `slug`: `varchar(100)`, уникальный в рамках `tenant` (`UNIQUE (tenant, slug)`);
  - `title`: `varchar(200)`, `description`: `text` (`default ''`);
  - `owner`: `@ManyToOne(() => User, { onDelete: 'RESTRICT' })` — ответственный владелец-пользователь;
  - `status`: `varchar(16)` (`'active' | 'archived'`, default `'active'`);
  - `orphaned`: `boolean` (`default false`) — выставляется при отключении последнего владельца, если не найден руководитель для автопередачи;
  - `quotaBytes`: `bigint` (`default 5 * 1024 * 1024 * 1024`);
  - `createdAt`, `updatedAt`.
- **`SpaceMember` (`space_member`)**:
  - PK `(id)` + `UNIQUE (space_id, subject_type, subject_id)`;
  - `spaceId`: FK → `space.id` (`ON DELETE CASCADE`);
  - `subjectType`: `varchar(16)` (`'user'` на этапе 1; колонка оставлена для расширения до `'department'` на этапе 2 без ломки схемы);
  - `subjectId`: `int` (ID пользователя);
  - `role`: `varchar(16)` (`'owner' | 'editor' | 'viewer'`);
  - `addedBy`: `varchar(200)`, `addedAt`: `timestamptz`.
- **`SpaceAgent` (`space_agent`)**:
  - `UNIQUE (space_id, agent_id)`, FK `space_id` → `space.id`, FK `agent_id` → `agent.id` (`ON DELETE CASCADE`), `addedBy`, `addedAt`.
- **`SpaceConnection` (`space_connection`)**:
  - `UNIQUE (space_id, connection_id)`, FK `space_id` → `space.id`, FK `connection_id` → `connection.id` (`ON DELETE CASCADE`), `allowedTools`: `text[]` nullable (`null` = все допущенные инструменты подключения, массив коротких имён инструментов или `mcp:{conn}/{tool}` = ограниченный поднабор), `addedBy`, `addedAt`.
- **Почему `subjectType` уже заложен в `SpaceMember`:** позволяет на этапе 2 добавить членство департаментов без миграции ключевых ограничений.

### 2. Клиентские и админские API пространств (`SpacesController`, `AdminSpacesController`)
- **Права:**
  - `space:create` — создаёт право создания Space для обычных пользователей (выдаётся по умолчанию или ролям в `typical-roles.ts`? В `typical-roles.ts` добавить `space:create` в `default` или отдельным решением: на этапе 1 `space:create` — `@Permission` на `POST /v1/spaces` с `isDefault: false` либо `isDefault: true`? В концепте §6.1: «Created via client (if user holds `space:create`) or Admin Console». Делаем `@Permission({ name: 'space:create', resource: 'space', isDefault: true })` или назначаемым через роли? Лучше: `isDefault: false`, но выдавать `employee` / `agent-author` / `unit-head` / `client-admin` через `TYPICAL_ROLES` / сид ролей, чтобы администратор мог отозвать `space:create` у роли `employee`!).
  - `admin:spaces:read` — просмотр всех Space в админ-консоли (`client-admin`, `security-officer`).
  - `admin:spaces:manage` — управление любым Space из админ-консоли: смена владельца, архивирование (`client-admin`).
- **Клиентские маршруты (`/v1/spaces`, под пользовательским JWT):**
  - `GET /v1/spaces` — список активных Space, где состоит текущий пользователь (включая `role`, число участников/агентов/подключений);
  - `POST /v1/spaces` (`@Permission('space:create')`) — создание Space, добавление создателя в `SpaceMember` как `owner`;
  - `GET /v1/spaces/:id` — карточка Space, список участников и ростер (доступно любому члену `owner | editor | viewer`, не-участнику — `403`);
  - `PATCH /v1/spaces/:id`, `POST /v1/spaces/:id/archive` — только `owner` Space;
  - `POST /v1/spaces/:id/members`, `PATCH /v1/spaces/:id/members/:userId`, `DELETE /v1/spaces/:id/members/:userId` — только `owner` Space; запрет снятия/удаления последнего `owner` (`409 last_owner`);
  - `PUT /v1/spaces/:id/agents/:agentId`, `DELETE /v1/spaces/:id/agents/:agentId` — только `owner`; проверяется `agent.currentVersion !== null && agent.status === 'active'`;
  - `PUT /v1/spaces/:id/connections/:connectionId` (с `{ allowedTools?: string[] | null }`), `DELETE /v1/spaces/:id/connections/:connectionId` — только `owner`.
- **Админские маршруты (`/v1/admin/spaces`):**
  - `GET /v1/admin/spaces` (`admin:spaces:read`) — постраничный список с фильтрами `status`, `orphaned`, поиском по `title`/`slug`/`owner`;
  - `GET /v1/admin/spaces/:id` (`admin:spaces:read`) — карточка Space с участниками и ростером;
  - `POST /v1/admin/spaces/:id/transfer-owner` (`admin:spaces:manage`) — смена `Space.owner` (делает нового владельца `owner` в `SpaceMember`, сбрасывает `orphaned = false`);
  - `POST /v1/admin/spaces/:id/archive` (`admin:spaces:manage`) — архивирование Space.

### 3. Внутренний API и space-member токен (`InternalSpacesController`)
- Маршруты под `TechnicalAccountGuard` + `@Internal('internal:runtime')`, `VERSION_NEUTRAL`:
  - `GET /internal/v1/spaces/:id` → `{ id, tenant, title, status, quotaBytes: number, agents: string[], connections: { id: string; allowedTools?: string[] }[] }` (`404 not_found`);
  - `GET /internal/v1/spaces/:id/members/:userId` → проверяет существование Space (`404`) и членство пользователя (`403 forbidden` если не участник или Space архивирован, или пользователь отключён), возвращает `{ spaceId, userId, role, spaceToken }`, где `spaceToken` — короткоживущий ES256 JWT (`KeysService.sign('capability', ...)` с `aud: CAPABILITY_TOKEN_AUDIENCE`, `sub`, `tenant`, `space_id: 'shared:' + id`, `space_role: role`, `pv`, коротким `exp` = `capabilityTokenTtlSec`), чтобы Gateway мог ходить в `@megabrain/space` от имени участника;
  - `GET /internal/v1/users/:userId/spaces` → проверяет пользователя (`404 not_found`), возвращает `{ spaces: [{ id, title, role, status }] }`.

### 4. Расширение `RunsService` (`src/modules/runs/`)
- Добавить `spaceId: varchar(64) nullable` и `threadId: varchar(200) nullable` в сущность `RunGrant` (`run_grant`).
- `AuthorizeRunRequest`: опциональные `spaceId?: string`, `threadId?: string`.
- В `RunsService.authorize(req)`:
  - Если `req.spaceId` указан:
    1. Найти `Space` (`404 not_found` если нет, `409 space_archived` или `403 forbidden` если `status !== 'active'`).
    2. Проверить `SpaceMember` для `(spaceId, 'user', userId)`: должен быть `'owner'` или `'editor'` (для `'viewer'` или отсутствующего — `403 forbidden`).
    3. Проверить `SpaceAgent` для `(spaceId, req.agentId)` (`403 forbidden` если агент не в ростере Space).
    4. Проверить в `prev` (при идемпотентном повторе `runId`), что `prev.spaceId === (req.spaceId ?? null)`.
- В `RunsService.compute(m, input)`:
  - Передавать `spaceId?: string` и `spaceRole?: 'owner' | 'editor'`.
  - Если `spaceId` задан:
    - Исключать все инструменты с `w.key.startsWith('fs.')` или принадлежащие очереди `'device'` в `BuiltinTool` (для чего `ToolsService.availableTo` или отдельный фильтр проверяет `queue !== 'device'`).
    - Для `w.source === 'mcp'` (`mcp:{conn}/{tool}`): проверять наличие записи `SpaceConnection` для `(spaceId, conn)`; если `allowedTools` не `null`, то `tool` (или полный `w.key`) должен входить в `allowedTools`. Не прошедшие фильтр инструменты попадают в `dropped`.
- В `RunsService.issue(...)`:
  - Если `run.spaceId` задан, загрузить актуальную роль участника и добавить в `CapabilityTokenClaims`: `space_id: 'shared:' + run.spaceId`, `space_role: spaceRole`.
- В `RunsService.renew(runId, token)` и `RunsService.upgrade(runId, token, version)`:
  - Если `run.spaceId` задан, повторно проверять активность Space, членство (`owner | editor`) и наличие `agentId` в `SpaceAgent`; пересчитывать инструменты с учётом актуального `SpaceConnection`. Если Space архивирован, пользователь удалён/понижен до `viewer` или агент снят с ростера — отказывать в продлении/обновлении (`403 forbidden`).

### 5. События `mb.cortex.events` и offboarding в `ShutdownService`
- Расширить тип `CortexEvent` (в контракте интеграции с `@megabrain/contracts/cortex` и `OutboxService`):
  - `space.member_removed`: `{ type, id, time, tenant, pv, spaceId, userId }`
  - `space.member_role_changed`: `{ type, id, time, tenant, pv, spaceId, userId, role }`
  - `space.roster_changed`: `{ type, id, time, tenant, pv, spaceId }`
  - `space.archived`: `{ type, id, time, tenant, pv, spaceId }`
- Внутри каждой мутирующей транзакции `SpacesService` вызывает `PolicyVersionService.bump(m)`, `AuditService.record(m, ...)` и `OutboxService.enqueue(m, ...)`.
- В `ShutdownService.disableUser(id, actor, reason)`:
  - После отзыва сессий/устройств находить все активные Space, где у пользователя `id` роль `owner` и нет другого активного `owner` в `SpaceMember`.
  - Для каждого такого Space искать активного руководителя в цепочке `Department.ancestors` пользователя `id` (пользователя в вышестоящем департаменте с ролью `unit-head` или `owner` — или настраиваемой ролью руководителя подразделения); если найден подходящий активный пользователь (отличный от `id`), переназначать ему `Space.owner` + обновлять/добавлять `SpaceMember(role='owner')` + ставить `space.member_role_changed` и запись аудита `space.owner_transferred`.
  - Если руководитель не найден — устанавливать `Space.orphaned = true` и писать аудит `space.orphaned`.

### 6. Локальное согласование контрактов до публикации `@megabrain/contracts`
- На уровне TypeScript/Zod в `megabrain-cortex` схемы `AuthorizeRunRequest`, `CapabilityTokenClaims` и `CortexEvent` расширяются в модулях `spaces`/`runs`/`outbox` совместимым образом (или при синхронном обновлении `megabrain-core/packages/contracts`), чтобы старые тесты `run-authorization` без `spaceId` продолжали работать без изменений.

## Risks / Trade-offs

- **Параллельные изменения с `user-agent-observability` в `admin-console`** → Дельта `admin-console` в `collaborative-spaces` добавляет только независимое требование `Раздел «Пространства»` (`SpacesSection`), не затрагивая `Разделы по правам` и `Раздел «Пользователи»`, что гарантирует бесконфликтное слияние.
- **Коллизии `slug` при создании Space** → Генерация уникального `slug` (или добавление суффикса) и `UNIQUE (tenant, slug)` с понятным `409 Conflict` при ручном указании занятого `slug`.
- **Неоднозначность «руководителя департамента» в `ShutdownService`** → В текущей модели департамента нет отдельного поля `headUserId`, есть роль `unit-head` у пользователей департамента и `ancestors` у `Department`. Выбираем ближайшего активного пользователя с ролью `unit-head` (или `client-admin`, если указано) в департаменте пользователя или ближайшем предке из `ancestors` (от низа к корню); при отсутствии такового или при неоднозначности без явного приоритета (детерминированный выбор по минимальному `id`, либо при отсутствии `unit-head` — пометка `orphaned = true` для ручной передачи в консоли).
- **Производительность `RunsService.compute()` при большом числе инструментов** → Запрос `SpaceConnection` и `BuiltinTool.queue` выполняется одним батчем в рамках существующей транзакции `authorize`/`renew`.

## Migration Plan

1. Создать TypeORM-миграцию для таблиц `space`, `space_member`, `space_agent`, `space_connection` и добавления `space_id`, `thread_id` в `run_grant`.
2. Обновить сиды ролей (`npm run seed:run`) для прав `space:create`, `admin:spaces:read`, `admin:spaces:manage`.
3. Откат: `npm run migration:revert` удаляет таблицы Space и колонки `run_grant` без потери существующих данных запусков.
