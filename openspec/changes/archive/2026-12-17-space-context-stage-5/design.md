# Design

## Context

См. [proposal.md](./proposal.md) и `megabrain-core/docs/concept/megabrain-context-concept.md` (§4, §6, §8.1, §11, §12). В `megabrain-cortex` уже есть:
- `Department.ancestors` (PostgreSQL `integer[]` с триггерами и GIN-индексом; важно: `select: false`, поэтому читается явным SQL `SELECT ancestors FROM departments WHERE id = $1`);
- `UserScopeService` (`src/modules/departments/user-scope.service.ts`) для ограничения `unit-head` поддеревом департаментов;
- `TenantPolicy` (`src/modules/runs/run.entity.ts`, таблица `tenant_policy`) и `PolicyAdminController` (`GET/PUT /api/v1/policy`);
- `cortex.space = { url, token }` (`src/config/cortex.config.ts`) — уже используется в `ObservabilityService` для metadata-only запросов к `@megabrain/space`;
- `SystemSetting` (`llm.embedding_model`), OpenBao `VaultKv` (`megabrain/llm/embedding#apiKey`), `LlmAdminController` + `InternalLlmController` и `<EmbeddingSettings />` в `admin/components/sections/llm-settings.tsx`;
- Client-side роутинг Admin Console (`admin/components/console.tsx`, `SECTIONS`), прокси `/api/[...path]/route.ts`, `PermissionReflectionService` (жёсткий список `controllerImports`!) и `RolesSeedService` (`TYPICAL_ROLES`).

## Goals / Non-Goals

**Goals:**
- Реализовать полный управляющий контур для контекстов Департаментов и Компании (`/contexts` в Admin Console, роль `context-curator`, subtree-ограничение `unit-head`, аудит, политика `context_policy`), строго без хранения и показа контента документов в Cortex.
- Довести передачу контекстных claims и событий оргструктуры до конца: `context_policy` + `has_external_tools` в `CapabilityTokenClaims`, `context_policy` в `SpaceTokenClaims`, `dept_ancestors` в `SessionTokenClaims`, `/internal/v1/departments`, `/internal/v1/policy/context`, и безусловный `pv` + `user.department_changed` при переносе пользователя/департамента.
- Добавить настройку опционального реранкера `llm.reranker_model` в `/settings/llm` по проверенному шаблону `llm.embedding_model`.

**Non-Goals:**
- Загрузка/просмотр текстов документов, чанков или векторов в Cortex — запрещено двухконтурной приватностью.
- Настройка `llm.stt_model` (аудио/ASR) — Post-MVP.

## Decisions

### 1. Политика данных `context_policy` и миграция `1797900000000-SpaceContextStage5Governance.ts`
- Добавить колонку `context_policy jsonb NOT NULL DEFAULT '{}'::jsonb` в таблицу `tenant_policy` (`TenantPolicy` в `src/modules/runs/run.entity.ts`) через обратимую идемпотентную миграцию `1797900000000-SpaceContextStage5Governance.ts`.
- Дефолты при чтении через `TenantContextPolicy.parse(row.contextPolicy ?? {})` из `@megabrain/contracts/context`:
  - `blockConfidentialWithExternalTools: true`
  - `defaultSensitivity: 'internal'`
  - `allowDepartmentPublishByUnitHead: true`
  - `defaultExpirationDays: null`
  - `allowExternalShare: false`
- `PolicyAdminController` (`GET/PUT /api/v1/policy`): принимает опциональный объект `contextPolicy`, валидирует строгой схемой, в одной транзакции сохраняет `tenant_policy`, увеличивает `pv`, записывает `audit.record(action: 'policy.updated')` и ставит `policy.context_updated` в `outbox_event` (`mb.cortex.events`).
- Внутренний эндпоинт `GET /internal/v1/policy/context` (`@Internal('internal:runtime')`) возвращает нормализованный `TenantContextPolicy`.

### 2. Токены и события смены департамента
- `RunsService.issue()` (`src/modules/runs/runs.service.ts`):
  - Читает `contextPolicy` из `tenant_policy` и добавляет `context_policy` в `CapabilityTokenClaims`.
  - Вычисляет `has_external_tools = grantedTools.some((t) => t.risk === 'external')` и добавляет в `CapabilityTokenClaims` (работает одинаково для inline `tools` и `tools_hash`!).
- `SpacesService.internalGetMember()` (`src/modules/spaces/spaces.service.ts`): добавляет `context_policy` в `SpaceTokenClaims`.
- `SessionTokenService.issue()` (`src/modules/auth/session-token.service.ts`): при наличии `user.departmentId` читает `SELECT ancestors FROM departments WHERE id = $1` и добавляет `dept_ancestors` в `SessionTokenClaims`.
- `InternalDepartmentsController` (`GET /internal/v1/departments`, `@Internal('internal:runtime')`): возвращает список активных департаментов `{ id, name, parentId, ancestors }[]` для резолвинга названий чипов в runtime.
- `DepartmentsAdminService` (`update`, `moveUser`) и `DirectorySyncService` (при изменении `departmentId`): безусловно инкрементируют `pv` и публикуют `user.department_changed` в `outbox_event` (`{ type: 'user.department_changed', tenant, pv, userIds, departmentId? }`), даже если набор эффективных ролей не изменился!

### 3. Модуль `src/modules/contexts/` (RBAC, Subtree, Metadata-only Proxy, Audit)
- Новый модуль `ContextsModule` (`src/modules/contexts/`):
  - `SpaceGovernanceClient` (использует `cortex.space.url` и `cortex.space.token`, таймаут 5 с; при отсутствии `CORTEX_SPACE_URL` возвращает `503 space_unavailable`): вызывает metadata-only эндпоинты `@megabrain/space` (`/v1/internal/contexts/:tenant*`, `/v1/internal/context-sources/:tenant`).
  - `ContextsAdminController` (`@Controller({ path: 'admin/contexts', version: '1' })`):
    - `GET /` (`@Permission('admin:contexts:read')`) — список контекстов (фильтрация по `level`, `scopeId`, `verified`, `expiringSoon`; для `unit-head` без глобального доступа фильтрует только `dept:{id}` из его поддерева + общие `company` на чтение).
    - `POST /` (`@Permission('admin:contexts:curate')`) — создание org-контекста (`level: 'company' | 'department'`, `departmentId?`, `name`, `description`, `verified`, `sensitivity`, `expiresAt`); `unit-head` может создавать только в своём поддереве (и только если `contextPolicy.allowDepartmentPublishByUnitHead !== false`), не `company`.
    - `GET /sources` (`@Permission('admin:contexts:read')`) — список метаданных источников (фильтр `scope`, `verified`, `sensitivity`, `expiringBefore`, `status`; ноль текстов!).
    - `GET /:contextId` (`@Permission('admin:contexts:read')`) — карточка метаданных контекста (участники-ссылки, шаринги, `verified`, `sensitivity`, `expiresAt`).
    - `PATCH /:contextId` (`@Permission('admin:contexts:curate')`) — обновление `name`, `description`, `verified`, `sensitivity`, `expiresAt`, `rules`, `archived`.
    - `POST /:contextId/promote` (`@Permission('admin:contexts:curate')`) — явная публикация источника/контекста вверх в целевой `dept:*` или `company:*`.
    - `DELETE /:contextId/shares/:shareId` (`@Permission('admin:contexts:curate')`) — отзыв шаринга.
    - `PATCH /sources` (`@Permission('admin:contexts:curate')`) — курация источника (`scope`, `sourceKind`, `sourceId`, `verified?`, `sensitivity?`, `expiresAt?`).
  - Каждая мутация записывает `audit_record` (`context.created`, `context.curated`, `context.promoted`, `context.source_curated`, `context.share_revoked`) без контента.
- Регистрация прав и ролей:
  - Добавить `ContextsAdminController` в `PermissionReflectionService.importControllerClasses()` (`src/utils/permission-reflection.service.ts`) — **обязательно**, иначе сид прав пропустит контроллер!
  - Добавить `contexts: 'Контексты'` в `SECTION` и `curate: 'Курация'` в `ACTION` в `src/modules/console/role-access.controller.ts`.
  - В `src/database/seeds/roles/typical-roles.ts`: добавить роль `context-curator` (`['admin:contexts:read', 'admin:contexts:curate']`) и добавить `admin:contexts:read`, `admin:contexts:curate` к `unit-head`. `client-admin` получает `admin:contexts:*` автоматически через маску `'*'`.

### 4. Настройка модели реранкера (`llm.reranker_model`)
- `src/modules/llm/reranker-presets.ts`:
  - `cohere`: `https://api.cohere.ai/v2/rerank`, модели `rerank-v3.5`, `rerank-multilingual-v3.0`.
  - `jina`: `https://api.jina.ai/v1/rerank`, модели `jina-reranker-v2-base-multilingual`, `jina-reranker-m0`.
  - `voyage`: `https://api.voyageai.com/v1/rerank`, модели `rerank-2.5`, `rerank-2`.
  - Плюс режимы `local` (TEI / vLLM / свой сервер, ключ необязателен) и `connection` (переиспользование `LlmConnection`).
- `LlmService`:
  - Константы `RERANKER_KEY = 'llm.reranker_model'`, `RERANKER_SECRET_PATH = 'megabrain/llm/reranker'`, `RERANKER_SECRET_REF = 'megabrain/llm/reranker#apiKey'`.
  - `getRerankerSettings()`, `setRerankerModel(actor, dto)` (Vault put/remove + `SystemSetting` + `audit.record('llm.reranker_model_set')` + `outbox.enqueue('llm.reranker_model_changed')`), `probeReranker(dto)` (10s timeout, `redirect: 'manual'`, тестовый запрос с 2 короткими документами, санитизация ошибок), `getInternalRerankerConfig()`.
- `LlmAdminController`: `GET/PUT /api/v1/admin/settings/llm/reranker`, `POST /api/v1/admin/settings/llm/reranker/probe`.
- `InternalLlmController`: `GET /internal/v1/llm-connections/reranker`.

### 5. Admin Console UI (`admin/`)
- `admin/components/console.tsx`: добавить раздел `contexts` (`need: ["admin:contexts:read"]`, иконка `Layers`/`BookCheck`) рядом с `spaces` и `databases`.
- `admin/components/sections/contexts.tsx`:
  - Вкладки/фильтры: Все, Компания, Департаменты, Пространства, Истекающие; форма создания org-контекста (выбор `Компания` или `Департамент` из `/admin/departments/tree`); карточка выбранного контекста с переключателем `Verified`, селектором `sensitivity`, полем `expiresAt`, таблицей источников (только метаданные!) с курацией каждой строки и кнопкой отзыва шаринга; сворачиваемая карточка политики данных (`GET/PUT /policy`, видимая при `admin:policy:read`).
- `admin/components/sections/llm-settings.tsx`: добавить `<RerankerSettings />` сразу после `<EmbeddingSettings />` + чистые функции валидации и unit-тест `admin/components/sections/llm-reranker.test.ts`.
- Локализация `admin/lib/i18n/`: извлечь все новые ключи и перевести во всех 8 нерусских словарях (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`), без ML-жаргона и с RTL-классами.

## Risks / Trade-offs

- **[Risk] Забыть добавить `ContextsAdminController` в `PermissionReflectionService`** → Зафиксировано как явный шаг и проверяется unit-тестом на сид прав.
- **[Risk] Недоступность `@megabrain/space` при открытии `/contexts`** → `SpaceGovernanceClient` возвращает аккуратный `503 space_unavailable`, а Admin Console показывает понятное сообщение об ошибке без падения страницы.
- **[Risk] Утечка прав `unit-head` на уровень `company` или чужие департаменты** → Жёсткая проверка в `ContextsAdminService` через `UserScopeService.departmentScopeIds()` на каждом read/write-методе + выделенные spec-тесты.
