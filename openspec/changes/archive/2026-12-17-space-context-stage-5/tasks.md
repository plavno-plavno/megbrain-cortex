# Tasks

## 1. Миграция `tenant_policy.context_policy` и политика данных

- [x] 1.1 Создать обратимую идемпотентную миграцию `src/database/migrations/1797900000000-SpaceContextStage5Governance.ts` (добавляет `context_policy jsonb NOT NULL DEFAULT '{}'::jsonb` в `tenant_policy`), обновить `TenantPolicy` (`src/modules/runs/run.entity.ts`), `PolicyAdminController` (`GET/PUT /api/v1/policy`: валидация `contextPolicy`, инкремент `pv`, аудит `policy.updated`, событие `policy.context_updated` в `outbox_event`) и добавить `GET /internal/v1/policy/context` (`@Internal('internal:runtime')`). Проверка: Jest-тесты политики в `src/modules/runs/runs.service.spec.ts`.
- [x] 1.2 Включить `context_policy` и вычисленный флаг `has_external_tools` (в том числе в режиме `tools_hash`) в `RunsService.issue()` (`CapabilityTokenClaims`) и `context_policy` в `SpacesService.internalGetMember()` (`SpaceTokenClaims`). Проверка: Jest-тесты в `src/modules/runs/runs.service.spec.ts` и `src/modules/spaces/spaces.service.spec.ts`.

## 2. Департаменты в токенах, служебный список и события `user.department_changed`

- [x] 2.1 Добавить `dept_ancestors` в `SessionTokenService.issue()` (`src/modules/auth/session-token.service.ts`) через явный SQL-запрос `SELECT ancestors FROM departments WHERE id = $1` и добавить внутренний контроллер `GET /internal/v1/departments` (`@Internal('internal:runtime')`, возвращает `[{ id, name, parentId, ancestors }]`). Проверка: Jest-тесты в `src/modules/auth/` и `src/modules/departments/`.
- [x] 2.2 Обновить `DepartmentsAdminService` (`update`, `moveUser`) и `DirectorySyncService` (при смене `departmentId` пользователя), чтобы безусловно увеличивать `pv` и ставить в outbox `mb.cortex.events` событие `user.department_changed`, даже если итоговый набор ролей не изменился. Проверка: Jest-тесты переноса пользователя/департамента без смены ролей в `src/modules/departments/` и `src/modules/directory-sync/`.

## 3. Модуль курации `src/modules/contexts/` (RBAC, Subtree, Metadata-only Proxy, Audit)

- [x] 3.1 Создать `src/modules/contexts/` (`SpaceGovernanceClient` через `cortex.space`, `ContextsAdminService`, `ContextsAdminController` `/api/v1/admin/contexts/*` с правами `admin:contexts:read` и `admin:contexts:curate`, subtree-проверкой `UserScopeService` для `unit-head` и записью `audit_record` на `context.created`, `context.curated`, `context.promoted`, `context.source_curated`, `context.share_revoked`, без контента документов) и подключить `ContextsModule` в `AppModule`. Проверка: Jest-тесты `src/modules/contexts/contexts.service.spec.ts`.
- [x] 3.2 Зарегистрировать `ContextsAdminController` в `PermissionReflectionService.importControllerClasses()` (`src/utils/permission-reflection.service.ts`), добавить раздел `contexts` и действие `curate` в `RoleAccessController` (`src/modules/console/role-access.controller.ts`), добавить встроенную роль `context-curator` и расширить `unit-head` правами `admin:contexts:read`/`admin:contexts:curate` в `src/database/seeds/roles/typical-roles.ts`. Проверка: Jest-тесты сидов ролей/прав и каталога прав.

## 4. Настройка модели реранкера `llm.reranker_model` (`src/modules/llm/` + Admin UI)

- [x] 4.1 Создать `src/modules/llm/reranker-presets.ts` (`cohere`, `jina`, `voyage`, `local`, `connection`), расширить `LlmService`, `LlmAdminController` (`GET/PUT /api/v1/admin/settings/llm/reranker`, `POST .../probe`) и `InternalLlmController` (`GET /internal/v1/llm-connections/reranker`): хранение ключа строго в OpenBao `megabrain/llm/reranker`, аудит `llm.reranker_model_set`, событие `llm.reranker_model_changed` в outbox, таймаут 10 с и `redirect: 'manual'` в Probe. Проверка: Jest-тесты `src/modules/llm/llm-reranker.service.spec.ts`.
- [x] 4.2 Добавить карточку `<RerankerSettings />` в `admin/components/sections/llm-settings.tsx` (пресеты, локальный URL, существующее подключение, кнопка «Проверить», без ML-жаргона в подсказках и без вывода ключа) и чистые unit-тесты `admin/components/sections/llm-reranker.test.ts`. Проверка: запуск тестов `admin` и сборка `admin/`.

## 5. Раздел `/contexts` в Admin Console, локализация (9 языков + RTL) и верификация

- [x] 5.1 Добавить раздел `contexts` в `admin/components/console.tsx`, реализовать `admin/components/sections/contexts.tsx` (вкладки Все / Компания / Департаменты / Пространства / Истекающие, создание org-контекста с выбором департамента, управление `Verified`/`sensitivity`/`expiresAt`, таблица метаданных источников, отзыв шарингов, карточка `context_policy`, 0 контента документов) и обновить `admin/lib/api.ts`. Проверка: компонентные/unit-тесты `admin/components/sections/contexts.test.ts` и сборка `admin/`.
- [x] 5.2 Извлечь и перевести все новые ключи Admin Console во всех 8 нерусских словарях (`admin/lib/i18n/{en,de,es,sv,fi,pl,ar,ur}.json`) с проверкой RTL-классов и выполнить финальную верификацию `megabrain-cortex`: `pnpm lint`, `pnpm build`, `pnpm test` и сборку `admin/`. Проверка: 0 ошибок линта/сборки/i18n и 100% зелёных тестов.

## Workflow follow-up

- После реализации и верификации этапа 5 во всех трёх репозиториях синхронизировать delta-спеки и заархивировать `space-context-stage-5`.
