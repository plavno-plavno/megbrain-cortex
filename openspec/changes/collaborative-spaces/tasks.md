# Tasks

## 1. Доменная модель Space, миграция и права

- [x] 1.1 Создать TypeORM-сущности `Space`, `SpaceMember`, `SpaceAgent`, `SpaceConnection` в `src/modules/spaces/entities/`, добавить опциональные поля `spaceId` и `threadId` в `RunGrant` (`src/modules/runs/run.entity.ts`) и написать миграцию Postgres; проверка: `npm run migration:run` и `npm run migration:revert` проходят чисто на БД разработки.
- [x] 1.2 Добавить права `space:create`, `admin:spaces:read`, `admin:spaces:manage` и обновить `src/database/seeds/roles/typical-roles.ts` (выдать `space:create` ролям сотрудников, `admin:spaces:read` роли `security-officer`, все `admin:spaces:*` роли `client-admin`); расширить схему `CortexEvent` событиями `space.member_removed`, `space.member_role_changed`, `space.roster_changed`, `space.archived` в `OutboxService`; проверка: unit-тесты сидов и разбора событий `CortexEvent` (`npm test`).

## 2. Сервис и API управления Space

- [x] 2.1 Реализовать `SpacesService` (`src/modules/spaces/spaces.service.ts`): создание/обновление/архивирование Space, управление участниками (`owner | editor | viewer`) с защитой последнего `owner`, управление ростером `SpaceAgent` (только опубликованные активные агенты) и `SpaceConnection` (`allowedTools`), атомарные `PolicyVersionService.bump`, `AuditService.record` и `OutboxService.enqueue`; проверка: unit-тесты бизнес-правил `SpacesService` (`npm test`).
- [x] 2.2 Реализовать клиентский `SpacesController` (`/v1/spaces`) и админский `AdminSpacesController` (`/v1/admin/spaces` — список, карточка, `transfer-owner`, `archive`) с проверкой ролей участника (`viewer` только чтение) и Swagger-документацией; проверка: E2E-тесты (`npm run test:e2e -- spaces-api`).
- [x] 2.3 Реализовать `InternalSpacesController` (`/internal/v1/spaces/:id`, `/internal/v1/spaces/:id/members/:userId` с подписью короткоживущего ES256 `spaceToken`, `/internal/v1/users/:userId/spaces`) под `TechnicalAccountGuard` и `@Internal('internal:runtime')`; проверка: E2E-тесты внутреннего API (`npm run test:e2e -- spaces-internal`).
- [x] 2.4 Доработать `ShutdownService.disableUser` (`src/modules/shutdown/shutdown.service.ts`) для передачи владения активными Space единственного `owner` активному руководителю в `Department.ancestors` либо выставления `orphaned = true` с аудитом и событием в `mb.cortex.events`; проверка: E2E-тесты offboarding (`npm run test:e2e -- spaces-offboarding`).

## 3. Авторизация Space-запусков в RunsService

- [x] 3.1 Расширить `RunsService.authorize`, `compute`, `issue`, `renew` и `upgrade` (`src/modules/runs/runs.service.ts`): проверка активности Space, роли `owner`/`editor`, агента в `SpaceAgent`, пересечение инструментов с `SpaceConnection` (`allowedTools`), исключение `fs.*` / очереди `device`, поля `space_id` и `space_role` в `CapabilityTokenClaims` и перепроверка при `renew`/`upgrade`; проверка: unit-тесты `RunsService.compute` (`npm test`).
- [x] 3.2 Написать E2E-тесты `run-authorization` для Space-запусков (успешная авторизация `editor`/`owner`, отказы для `viewer`/постороннего/архивного Space/отсутствующего агента, фильтрация `allowedTools` и вырезание `fs.*`, `space_id`/`space_role` в токене, отказ при продлении после удаления/понижения/архивации, регрессия обычных запусков без `spaceId`); проверка: `npm run test:e2e -- run-authorization`.

## 4. Админ-консоль: раздел «Пространства»

- [x] 4.1 Добавить раздел «Пространства» (`admin:spaces:read`) в `admin/components/console.tsx` и реализовать `admin/components/sections/spaces.tsx` (список Space с фильтрами `status`, `orphaned`, карточка состава и ростера, действия передачи владельца и архивирования с подтверждением под `admin:spaces:manage`); проверка: Vitest (`npm --prefix admin test`) и Playwright E2E `admin-console`.

## 5. Итоговая верификация и сквозная проверка

- [x] 5.1 Прогнать полный набор проверок (`npm run lint`, `npm test`, `npm run test:e2e`, линт/сборка/тесты `admin/`); проверка: все команды завершаются с кодом 0 без пропусков и регрессий.
- [x] 5.2 Выполнить сквозную проверку на стенде с `megabrain-core` (`SpaceThreadWorkflow`, `@megabrain/space`, Redpanda `mb.cortex.events`): создание Space, приглашение участников, авторизация запуска с `space_id`, публикация `space.member_removed` и `space.archived`; проверка: лог прогона приложен к отчёту приёмки.
