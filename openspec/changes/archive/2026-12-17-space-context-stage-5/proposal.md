# Proposal

## Why

На этапах 1–4 Cortex получил `llm.embedding_model`, `dept_ancestors` в capability/space-токенах и 6 платформенных инструментов `context.*@1`. Однако администраторам и руководителям подразделений пока негде управлять корпоративными контекстами Компании и Департаментов, назначать кураторов, проставлять метки `Verified`, сроки актуальности `expires_at`, правила классификации `sensitivity` в `TenantPolicy` и подключать опциональную модель реранкера `llm.reranker_model`. Кроме того, перенос сотрудника в другой департамент без смены ролей сейчас не обновляет `pv` и не оповещает runtime. Этап 5 закрывает управляющий контур **Megabrain Context v1.0** при строгом соблюдении двухконтурной приватности.

## What Changes

- **Раздел `/contexts` в Admin Console, роль куратора и metadata-only управление (двухконтурная приватность):**
  - Ввести права `admin:contexts:read` и `admin:contexts:curate`, встроенную роль `context-curator` и расширить `unit-head` курацией в пределах своего поддерева департаментов (`UserScopeService`). Зарегистрировать контроллер в `PermissionReflectionService` и обновить `RoleAccessController`.
  - Реализовать `ContextsAdminController` (`/api/v1/admin/contexts/*`) как metadata-only прокси к `@megabrain/space` (через `cortex.space`), с жёстким RBAC, subtree-проверкой для `unit-head` и записью в `audit_record` всех операций курации (`context.created`, `context.curated`, `context.promoted`, `context.source_curated`, `context.share_revoked`). Контент документов и чанки никогда не попадают в Cortex.
  - Добавить верхнеуровневый раздел `/contexts` в Admin Console (фильтры Компания / Департаменты / Пространства / Истекающие, создание org-контекста, переключение `Verified`, `sensitivity`, `expires_at`, отзыв шарингов, карточка политики данных, 9 языков + RTL).
- **Политика данных `context_policy`, токены и события оргструктуры:**
  - Миграция `1797900000000-SpaceContextStage5Governance.ts` добавляет `context_policy jsonb` в `tenant_policy`.
  - Расширить `PolicyAdminController` (`GET/PUT /api/v1/policy`) и добавить `GET /internal/v1/policy/context` + `GET /internal/v1/departments`; публиковать `policy.context_updated` в `mb.cortex.events`.
  - Передавать `context_policy` и `has_external_tools` в `CapabilityTokenClaims` (`RunsService.issue`), `context_policy` в `SpaceTokenClaims` (`SpacesService.internalGetMember`) и `dept_ancestors` в `SessionTokenClaims` (`SessionTokenService.issue`).
  - Гарантировать инкремент `pv` и публикацию `user.department_changed` при переносе пользователя или перестройке ветки департамента (в `DepartmentsAdminService` и `DirectorySyncService`), даже если итоговые роли не изменились.
- **Настройка модели реранкера `llm.reranker_model` в `/settings/llm`:**
  - По образцу `llm.embedding_model`: `SystemSetting` ключ `llm.reranker_model`, пресеты (`cohere`, `jina`, `voyage`, `local`, `connection`), секрет в OpenBao (`megabrain/llm/reranker#apiKey`), админ-API `GET/PUT /api/v1/admin/settings/llm/reranker` и `POST .../probe`, внутренний эндпоинт `GET /internal/v1/llm-connections/reranker`, аудит `llm.reranker_model_set`, событие `llm.reranker_model_changed` и карточка `<RerankerSettings />` в Admin Console.
- **Отложено на следующие этапы (Post-MVP):**
  - Настройка модели транскрипции аудио `llm.stt_model` — отложена вместе с Post-MVP этапом аудио/ASR.
  - Хранение или предпросмотр текстов документов внутри Cortex Admin Console — запрещено инвариантом двухконтурной приватности навсегда.

## Capabilities

### New Capabilities
- `context-governance`: раздел `/contexts` в Admin Console, роль `context-curator` и права `admin:contexts:read`/`curate`, subtree-изоляция `unit-head`, metadata-only прокси к Space Service, аудит курации и политика данных `context_policy` в `tenant_policy`.
- `reranker-model-settings`: настройка модели реранкера `llm.reranker_model` в `/settings/llm` с пресетами, локальным URL, OpenBao `secretRef`, Probe, внутренним API и событием `llm.reranker_model_changed`.

### Modified Capabilities
- `run-authorization`: передача `context_policy` и `has_external_tools` в `CapabilityTokenClaims`, `context_policy` в `SpaceTokenClaims`, `dept_ancestors` в `SessionTokenClaims`, служебные эндпоинты `/internal/v1/policy/context` и `/internal/v1/departments`, событие `policy.context_updated`.
- `org-structure`: при переносе пользователя между департаментами или изменении дерева подразделений (вручную и через AD-синхронизацию) обязательно инкрементировать `pv` и публиковать `user.department_changed` независимо от изменения ролей.

## Impact

- Модули Cortex: `src/modules/contexts/` (новый), `src/modules/llm/`, `src/modules/runs/`, `src/modules/spaces/`, `src/modules/auth/`, `src/modules/departments/`, `src/modules/directory-sync/`, `src/modules/console/`, `src/database/seeds/`, `src/utils/permission-reflection.service.ts`.
- Admin Console (`admin/`): `console.tsx`, `components/sections/contexts.tsx`, `components/sections/llm-settings.tsx`, `lib/api.ts`, 9 словарей `admin/lib/i18n/`.
- Миграции: `1797900000000-SpaceContextStage5Governance.ts` (обратимая, идемпотентная).
