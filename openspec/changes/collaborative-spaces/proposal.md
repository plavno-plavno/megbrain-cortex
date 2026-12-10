# Proposal

## Why

Сейчас в `megabrain2` каждый сотрудник работает изолированно в своём личном `HarnessWorkflow` и приватном пространстве, и в `megabrain-cortex` нет модели совместных рабочих пространств (`Space`), курируемого ростера агентов и подключений для команды, а также проверки пересечения прав «пользователь ∩ агент ∩ пространство» при выдаче токенов полномочий.

## What Changes

Реализация серверной части этапа 1 MVP концепта `docs/concept/megabrain-spaces-concept.md` в `megabrain-cortex`:

- **Доменные сущности Space в Postgres**: `Space` (`id`, `tenant`, `slug`, `title`, `description`, `owner`, `status: 'active' | 'archived'`, `quotaBytes`, `createdAt`), `SpaceMember` (`spaceId`, `subjectType: 'user'`, `subjectId`, `role: 'owner' | 'editor' | 'viewer'`), `SpaceAgent` (`spaceId`, `agentId`, `addedBy`, `addedAt`), `SpaceConnection` (`spaceId`, `connectionId`, `allowedTools?`, `addedBy`).
- **Клиентские и админские API управления Space**:
  - создание Space пользователем с правом `space:create` (создатель автоматически становится `owner` в `SpaceMember`) или администратором;
  - просмотр своих Space, списка участников, ростера агентов и подключений;
  - приглашение/удаление участников и смена роли (`owner | editor | viewer`) с защитой от потери последнего `owner`;
  - добавление и удаление опубликованных `active` агентов (`SpaceAgent`) и подключений (`SpaceConnection`, включая опциональный фильтр `allowedTools`);
  - архивирование Space и передача владения (в том числе при отключении владельца в `ShutdownService.disableUser` — руководителю департамента или пометка `orphaned` для передачи в админ-консоли).
- **Внутренние API и события `mb.cortex.events`**:
  - маршруты под `TechnicalAccountGuard` + `@Internal('internal:runtime')`: `GET /internal/v1/spaces/:id`, `GET /internal/v1/spaces/:id/members/:userId` (включая выпуск space-scoped member capability token), `GET /internal/v1/users/:userId/spaces`;
  - события в `OutboxService` (`mb.cortex.events`) и аудит (`audit_record`) в одной транзакции: `space.member_removed`, `space.member_role_changed`, `space.roster_changed`, `space.archived`.
- **Расширение `RunsService.authorize()` и `renew()`**:
  - поддержка опциональных `spaceId` и `threadId` в `AuthorizeRunRequest`;
  - проверка активности Space, роли участника (`owner` или `editor`, но не `viewer`), наличия `agentId` в `SpaceAgent` и активности агента;
  - пересечение прав инструментов `AgentSpec.tools ∩ User authz_grant ∩ SpaceConnection (+ allowedTools) ∩ Admitted \ TenantPolicy.deniedTools` с безусловным удалением локальных инструментов устройства `fs.*` при наличии `spaceId`;
  - добавление `space_id` (`shared:{spaceId}`) и `space_role` в подписанный ES256 `CapabilityTokenClaims`.
- **Админ-консоль (`admin/`)**: раздел «Пространства» (`admin:spaces:read`, `admin:spaces:manage`) для просмотра списка Space клиента, состава участников и ростера, архивирования и переназначения владельца (в том числе осиротевших пространств).

**Отложено на следующие этапы** (`megabrain-spaces-concept.md`, раздел 10, этапы 2–3):

- членство департаментов (`subjectType: 'department'`) в `SpaceMember` с раскрытием по `Department.ancestors` (этап 2);
- параллельный мультиагентный режим **Compare** (UI и оркестрация в `SpaceThreadWorkflow`), доска **Pinned Outcomes** (`artifacts.pinned`) и выбор `@file` в композере (этап 2);
- общие `Collections` (`IngestWorkflow`) и `Datasets` пространства, `spaceReadInTurn` taint-guard, `othersJoinedTurn` для `steered` согласований (этап 2);
- потребление `mb.space.events` и расписание/событийные сервисные агенты Space (`WatchWorkflow`), кросс-Space публикация артефактов, legal hold и политики ретенции Space (этапы 2–3).

**Граница между репозиториями**: реализация `SpaceThreadWorkflow`, миграция RLS в `megabrain-core/packages/space/`, мультиплексирование `space.subscribe` в Gateway и UI потоков/файлов в `megabrain-client` выполняются в соответствующих репозиториях по контрактам, зафиксированным здесь и в `@megabrain/contracts`.

## Capabilities

### New Capabilities

- `collaborative-spaces`: доменная модель `Space` / `SpaceMember` / `SpaceAgent` / `SpaceConnection`, клиентские/админские/внутренние API пространств, события `space.*` в `mb.cortex.events`, выпуск space-member токенов и передача владения при offboarding в `ShutdownService`.

### Modified Capabilities

- `run-authorization`: поддержка `spaceId`/`threadId` при выдаче и продлении токена полномочий, пересечение инструментов с `SpaceConnection` (+ `allowedTools`), запрет локальных инструментов `fs.*` в Space-запусках, поля `space_id` и `space_role` в `CapabilityTokenClaims`.
- `admin-console`: добавление раздела «Пространства» для управления и обзора Space клиента (отдельное требование без конфликта с изменениями `user-agent-observability`).

## Impact

- **Бэкенд (`src/`)**:
  - новый модуль `src/modules/spaces/` (`SpacesModule`, `SpacesService`, `SpacesController`, `InternalSpacesController`, `AdminSpacesController`, сущности `Space`, `SpaceMember`, `SpaceAgent`, `SpaceConnection`) + миграция Postgres;
  - доработка `src/modules/runs/runs.service.ts` и `run.entity.ts` (`spaceId`, `threadId` в `RunGrant` и `compute()`/`authorize()`/`renew()`/`upgrade()`);
  - доработка `src/modules/shutdown/shutdown.service.ts` (обработка активных Space отключаемого владельца);
  - доработка `src/modules/outbox/outbox.service.ts` и контрактов `@megabrain/contracts/cortex` (схемы `AuthorizeRunRequest`, `CapabilityTokenClaims`, `CortexEvent` `space.*`, ответы `/internal/v1/spaces/*`);
  - новые права (`space:create`, `admin:spaces:read`, `admin:spaces:manage`) и обновление `src/database/seeds/roles/typical-roles.ts`.
- **Консоль администратора (`admin/`)**: новый раздел `SpacesSection` и пункт меню в `admin/components/console.tsx`.
- **Документация**: источник требований — `docs/concept/megabrain-spaces-concept.md`.
