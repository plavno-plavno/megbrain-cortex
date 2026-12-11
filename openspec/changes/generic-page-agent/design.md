# Design: Системный агент `page-builder` и инструменты `page.*` в `megabrain-cortex`

## Context

Мотивация и состав изменений описаны в [proposal.md](./proposal.md), поведенческие требования — в дельта-спеках `specs/{agent-catalog,tool-registry,run-authorization,emergency-shutdown,admin-console}/spec.md`.

### Текущее состояние кодовой базы `megabrain-cortex`

- **Каталог агентов (`src/modules/agents/`):** таблица `agent` хранит `id`, `title`, `description`, `ownerId` (`NOT NULL FK -> user.id`), `status ('active' | 'stopped')`, `source ('ci' | 'builder')`, `starters`, `currentVersion`; таблица `agent_version` защищена триггером `agent_version_no_update`. Загрузка из CI идёт через `CiAgentsController`, правка в конструкторе — через `BuilderController` (`AgentDraft`), жёсткое удаление — через `DELETE /api/v1/agents/:agentId` (`AgentsService.remove`).
- **Реестр инструментов (`src/modules/tools/`):** таблица `builtin_tool` хранит `(name, version)` (unique), `queue`, `description`, `riskClass ('read' | 'write' | 'external' | 'irreversible' | null)`, `release`. Очередь ограничена `ToolRegistration.queue` из `@megabrain/contracts/cortex` (`llm | mcp | web-fetch | docs | space | system | device | notify`) — очереди `sandbox` ещё нет. Политика согласования вычисляется в `src/modules/authz/approval.ts`: `defaultApproval('read') === 'never'`, для всех остальных классов — `'always'`.
- **Авторизация запусков (`src/modules/runs/`):** `POST /internal/v1/runs` принимает `AuthorizeRunRequest` (`runId`, `userId`, `agentId`, `version`, `parentRunId?`, `spaceId?`, `threadId?`), хранит снимок запуска в `run_grant` и выданного набора в `run_permission_set`, подписывает JWT `CapabilityTokenClaims` ключом `capability` (ES256). Для дочернего запуска `RunsService.compute()` пересекает инструменты спеки с `parentTools` родительского запуска. Сейчас в `AuthorizeRunRequest` нет явного сигнала, доставляет ли запуск поток в `megabrain-client` или является фоновым (`watch`/CI/headless).
- **Экстренное отключение (`src/modules/shutdown/`):** `POST /api/v1/agents/:agentId/stop` и `/resume` меняют `agent.status`, инкрементируют `policy_version`, ставят в `outbox_event` событие `agent.stopped` / `agent.resumed` для `mb.cortex.events` и пишут запись в `audit_record`.
- **Админ-консоль и конструктор (`admin/`, `src/modules/console/`):** разделы `agents.tsx` (каталог, карточка с вкладками «Версии» и «Сессии и телеметрия»), `tools.tsx` (встроенные инструменты и MCP), `builder/editor.tsx` и `builder/sections.tsx` (трёхколоночный редактор, помощник, проверка, дифф, публикация, откат).
- **Установка и мультитенантность:** в текущей версии cortex одна установка обслуживает одного клиента (`CORTEX_TENANT`, одна запись в `organization`); механизм bootstrap проектируется так, чтобы идемпотентно работать и на single-tenant установке, и при будущем создании новых тенантов.

### Совместимость и пересечения с активными OpenSpec change

В `openspec/changes/` есть завершённые/активные изменения, чей код уже в репозитории, но спеки ещё не заархивированы в `openspec/specs/`:

| Активный change | Статус | Пересечение с `generic-page-agent` | Как согласуем |
|---|---|---|---|
| `agent-builder` | complete (47/47) | Расширяет `agent.source`, добавляет `AgentDraft`, `BuilderController`, `BuilderService`, `BuilderAssistantService`, UI конструктора | Не создаём конфликтующую дельту на несуществующий в `openspec/specs/` spec `agent-builder`; требования к UI конструктора размещены в `specs/admin-console/spec.md`, а в коде расширяем `BuilderService`/`BuilderEditor` режимом `source = 'platform'` и блокировкой `page.create@1` / скрытием `systemOnly`. |
| `collaborative-spaces` | complete (11/11) | Модифицирует `run-authorization` (`spaceId`, `threadId`, `admitSpace`, фильтрация `SpaceConnection`, вырезание `fs.*`) и `SpacesService` | Дельта `specs/run-authorization/spec.md` опирается на базовый `openspec/specs/run-authorization/spec.md` и выносит новое поведение в `## ADDED Requirements`, чтобы избежать текстовых конфликтов при архивации обоих change. В коде `admitSpace` допускает делегированный `page-builder` без `SpaceAgent` (аналогично `HARNESS_AGENT_ID`), а `SpacesService.addAgent` отклоняет ручную привязку системного агента (`409 system_agent_managed`). |
| `run-version-rollback` | in-progress (2/3) | Модифицирует требование «Полномочия для новой версии идущего workflow» (`RunsService.upgrade`) | Не трогаем это требование в дельта-спеке; в коде `RunsService.upgrade` использует сохранённые в `run_grant` поля `clientFacing` и `delegatedDataSources` при пересчёте прав. |
| `user-agent-observability` и `agent-telemetry-tab` | complete (15/15, 11/11) | Проекции `agent_run`, `agent_run_event`, `usage_daily`, вкладка «Сессии и телеметрия», остановка запуска `POST /v1/admin/runs/:runId/cancel` | `page-builder` автоматически наследует всю наблюдаемость Tier 1: `ObservabilityIngestService` подхватывает `parentRunId` из `run_grant`, карточка `page-builder` сохраняет вкладку «Сессии и телеметрия», а запуски `page-builder` видны и в дочерних запусках родительской трассы. |
| `cortex-mcp-server` | in-progress (19/20) | Проксирует админ-маршруты агентов и инструментов через `src/modules/mcp/catalog.ts` | Все запреты мутаций (`403 system_agent_immutable`, `403 platform_tool_immutable`) вводятся на уровне сервисов и HTTP-контроллеров, поэтому MCP-сервер автоматически наследует ту же защиту без обхода. |

## Goals / Non-Goals

**Goals:**
- Обеспечить детерминированный, идемпотентный и безопасный при нескольких репликах запуск системного агента `page-builder` и 8 инструментов `page.*` в каждой установке/тенанте.
- Исключить любые пользовательские и административные мутации `page-builder` и платформенных инструментов на всех уровнях (UI, REST API, CI API, MCP, БД), сохранив полный контур экстренного отключения и Tier-1 телеметрии.
- Гарантировать строгое сужение прав дочернего запуска `page-builder` (невозможность рекурсии, отсутствие `fs.*` и `mcp:*`, read-only только на переданные `dataSources`, write-only в `artifacts/page-builder/{runId}/`) без ослабления существующей модели `run-authorization`.
- Сохранить полную обратную совместимость контрактов `@megabrain/contracts/cortex` для существующих тестов (`capability-token-doc.spec.ts`, `agent-catalog-doc.e2e-spec.ts`, `tool-registration-doc.e2e-spec.ts`).

**Non-Goals:**
- Реализация песочницы, сборки HTML, Chromium-проверок, `page.create` / `page.*` воркеров и Temporal workflow (зона ответственности `megabrain-core`).
- Отображение split-view превью HTML-артефактов в десктоп-клиенте (зона ответственности `megabrain-client`).
- Персонализация брендинга, политика opt-out для `page.create`, пороги `page.review`, двусторонний `megabrain.submit` и маркетплейс навыков (отложено на этап 2+, см. `proposal.md`).

## Decisions

### Решение 1. Модель системного агента в `agent` и защита на уровне БД

- **Схема БД (`agent`):**
  - `origin varchar(20) NOT NULL DEFAULT 'tenant'` (`'tenant' | 'platform'`).
  - `kind varchar(20) NOT NULL DEFAULT 'custom'` (`'custom' | 'system'`).
  - `source` расширяется с `varchar(10)` до `varchar(20)` и принимает `'ci' | 'builder' | 'platform'`.
  - `"ownerId"` становится `NULL`-допустимым с ограничением целостности:
    ```sql
    ALTER TABLE "agent" ADD CONSTRAINT "CHK_agent_owner_required"
      CHECK (("origin" = 'platform' AND "kind" = 'system') OR "ownerId" IS NOT NULL);
    ```
  - `platformSpecSha256 varchar(64) NULL` — хэш канонического платформенного бандла (шаблон спеки + инструкции + 7 навыков) для идемпотентного определения обновлений при релизе.
  - Триггер БД `agent_system_no_delete` (`BEFORE DELETE ON "agent" FOR EACH ROW`), бросающий исключение при `OLD.kind = 'system'` (по аналогии с `agent_version_no_update` из `1796716140748-AgentCatalog.ts`).
- **Сериализация владельца:** в ответах API (`AgentsAdminController`, `ConsoleController`, `BuilderService.summary`), если `agent.owner === null`, возвращается `owner: 'platform'` вместе с полями `origin: 'platform'`, `kind: 'system'`, `source: 'platform'`. В `AgentSpec` (`agent_version.spec`) поле `owner.createdBy` равно `'platform'` (удовлетворяет схеме `AgentSpec` в `@megabrain/contracts`).
- **Альтернатива:** создавать фиктивного пользователя `platform@megabrain.local` в таблице `user` и привязывать `ownerId` к нему. Отвергнута: фиктивный пользователь засоряет раздел «Пользователи», счётчики лицензий, AD-синхронизацию и рискует быть случайно отключённым администратором.

### Решение 2. Идемпотентный bootstrap `page-builder` и бандл 7 навыков

- **Расположение платформенного бандла:** статический пакет в `src/modules/agents/platform/page-builder/` (`manifest.ts`, `instructions.md`, 7 просмотровых навыков `page-report`, `page-presentation`, `page-analytics`, `page-diagrams`, `page-timeline`, `page-comparison`, `page-spec` из `f-labs-io/agent-html-skills` MIT, согласованные с `@megabrain/page-skills` в `megabrain-core`, плюс `THIRD_PARTY_NOTICES` / `LICENSE.agent-html-skills.MIT`). В `manifest.ts` фиксируются `AGENT_ID = 'page-builder'`, `TITLE = 'Конструктор страниц'`, описание, 7 дескрипторов навыков, ровно 7 ссылок системных инструментов `registry:page.*@1` (все с `approval: 'never'`, `riskClass: 'read'`; runtime `megabrain-core` добавляет `skill.load` и `image.analyze`), `capabilities: { canCreateWatch: false, canRunAgents: [] }`, `limits: { maxSteps: 80, maxTokens: 4_000_000, timeout: '15m' }` (концепт megabrain2 §11.5.1). Инструменты `space.read@1` и `space.save_artifact@1` намеренно НЕ включаются в спеку `page-builder`: во-первых, они регистрируются лениво воркерами с `riskClass = null` и сломали бы bootstrap на чистой БД; во-вторых, `space.save_artifact@1` имеет класс риска `write` (`approval = 'always'`), что вызывало бы HITL-останов при сохранении `plan.json`. Чтение грантов (`data`/`revise`) и сохранение `plan.json`/`.html`/`.report.json` выполняются внутри `page.load_data@1`, `page.write_files@1` и `page.snapshot@1` через `SpaceClient` от имени токена запуска в рамках `space_access`.
- **Сервис `PlatformAgentsBootstrapService`:**
  - Реализует `OnApplicationBootstrap` (запускается автоматически при старте приложения после миграций) и экспортирует идемпотентный метод `bootstrap(tenant?: string)` для `runSeeds` и будущего хука провижининга тенанта.
  - Работает под транзакционной блокировкой `SELECT pg_advisory_xact_lock(hashtext('platform_agent:page-builder'))` — исключает гонки при параллельном старте нескольких реплик cortex.
  - Вычисляет `sha256` от канонического JSON `(manifest + instructions + отсортированные 7 навыков + releaseVersion)`.
  - Если `page-builder` отсутствует: определяет модель из `LlmService.models()` (`isDefault`, fallback `{ provider: 'deepseek', id: 'deepseek-chat' }`), формирует `AgentSpec` версии 1, проверяет через `parseAgentSpec` и наличие всех 7 инструментов в `builtin_tool`, записывает `instructions.md` и 7 навыков в `BlobStore` (`blob://agents/{tenant}/page-builder/1/...`), вставляет `agent` (`origin = 'platform'`, `kind = 'system'`, `source = 'platform'`, `owner = null`, `status = 'active'`, `currentVersion = 1`, `platformSpecSha256`) и `agent_version` (`uploadedBy = 'platform:{release}'`), пишет аудит `agent.platform_released`.
  - Если `page-builder` уже есть и `platformSpecSha256 === hash`: no-op.
  - Если `page-builder` уже есть и `platformSpecSha256 !== hash`: создаёт версию `max + 1`, загружает новые блобы (не трогая блобы прежних версий), обновляет `currentVersion`, `title`, `description`, `platformSpecSha256`, **не изменяя `status`** (если администратор ранее выполнил экстренную остановку, агент остаётся `stopped`!), пишет `agent.platform_released` в `audit_record`.
  - **Обработка `DisabledBlobStore` (dev/e2e без S3):** при `BlobStoreDisabledError` логируется предупреждение, но запись в БД в dev/test-режиме не блокирует старт (при настроенном S3 ошибка записи откатывает транзакцию целиком, как в `BuilderService.publish`).
- **Альтернатива:** вшивать полный JSON спеки прямо в SQL-миграцию. Отвергнута: при последующих релизах платформы потребовались бы ручные SQL-миграции на каждую правку промпта или навыка, а тексты инструкций всё равно нужно синхронизировать с S3 `BlobStore` для runtime.

### Решение 3. Матрица защиты системного агента по всем точкам входа

Централизованный helper `assertMutableAgent(agent)` в `src/modules/agents/platform/guards.ts` бросает `ForbiddenException({ code: 'system_agent_immutable', message: 'system platform agent cannot be modified or deleted' })` при `agent.kind === 'system'`.

| Точка входа | Операция | Поведение для `page-builder` |
|---|---|---|
| `POST /api/v1/agents/versions` (`AgentsAdminController`) | Загрузка версии | `403 system_agent_immutable` |
| `POST /internal/v1/agents/versions` (`CiAgentsController`) | Загрузка версии из CI | `403 system_agent_immutable` |
| `PUT/PATCH /api/v1/agents/:id/versions/:v` | Правка версии | `403 system_agent_immutable` |
| `POST /api/v1/agents/:id/versions/:v/publish` | Публикация | `403 system_agent_immutable` |
| `DELETE /api/v1/agents/:id` (`AgentsService.remove`) | Удаление | `403 system_agent_immutable` + триггер БД `agent_system_no_delete` |
| `POST /api/v1/admin/agents` (`BuilderController.create`) | Создание с `id = page-builder` | `403 system_agent_immutable` (зарезервированный системный id) |
| `POST/PUT /api/v1/admin/agents/:id/draft` | Открытие / сохранение черновика | `403 system_agent_immutable` |
| `POST /api/v1/admin/agents/:id/draft/{publish,reject,assist}` | Публикация, отклонение, помощник | `403 system_agent_immutable` |
| `PUT /api/v1/admin/agents/:id/draft/assist/history` | Сохранение истории помощника | `403 system_agent_immutable` |
| `POST /api/v1/admin/agents/:id/{rollback,adopt}` | Откат / перевод в конструктор | `403 system_agent_immutable` |
| `POST /api/v1/spaces/:spaceId/agents` (`SpacesService.addAgent`) | Ручная привязка к Space | `409 system_agent_managed` (доступен автоматически через `page.create`) |
| `POST /api/v1/agents/page-builder/{stop,resume}` (`ShutdownController`) | Экстренная остановка / включение | **РАЗРЕШЕНО** (`admin:agents:stop`, аудит, `pv++`, `mb.cortex.events`) |
| `GET /api/v1/admin/agents/*`, `/builder`, `/versions`, `/runs`, `/usage` | Чтение и телеметрия | **РАЗРЕШЕНО** (полная наблюдаемость + просмотр версий/инструкций/навыков) |
| `GET /internal/v1/agents/page-builder*` и `/users/:id/agents` | Выдача runtime | **РАЗРЕШЕНО** (в `/users/:id/agents` виден всем активным пользователям при `status = 'active'`) |
| Cortex MCP (`src/modules/mcp/catalog.ts`) | Любой инструмент агента | Проксирует в контроллеры выше → идентичная защита |

### Решение 4. Реестр инструментов `builtin_tool`, очередь `sandbox` и выбор класса риска `read`

- **Новые колонки `builtin_tool`:**
  - `systemOnly boolean NOT NULL DEFAULT false`
  - `autoAttach varchar(32) NOT NULL DEFAULT 'none'` (`'none' | 'client-facing'`)
  - `managedByPlatform boolean NOT NULL DEFAULT false`
  - `inputSchema jsonb NULL`, `outputSchema jsonb NULL` (JSON Schema дескрипторы контракта инструмента)
- **Состав 8 платформенных инструментов (идемпотентно сидируются миграцией и проверяются при bootstrap):**

| Ключ реестра | `queue` | `riskClass` | `systemOnly` | `autoAttach` | `managedByPlatform` |
|---|---|---|---|---|---|
| `registry:page.create@1` | `system` | `read` | `false` | `client-facing` | `true` |
| `registry:page.write_files@1` | `sandbox` | `read` | `true` | `none` | `true` |
| `registry:page.load_data@1` | `sandbox` | `read` | `true` | `none` | `true` |
| `registry:page.build@1` | `sandbox` | `read` | `true` | `none` | `true` |
| `registry:page.behave@1` | `sandbox` | `read` | `true` | `none` | `true` |
| `registry:page.check@1` | `sandbox` | `read` | `true` | `none` | `true` |
| `registry:page.snapshot@1` | `sandbox` | `read` | `true` | `none` | `true` |
| `registry:page.review@1` | `llm` | `read` | `true` | `none` | `true` |

- **Дескрипторы `page.create@1` (`inputSchema` / `outputSchema`):**
  - Вход: `{ brief: string, kind?: string (открытый enum; рекомендуемые значения: "report" | "presentation" | "dashboard" | "diagram" | "timeline" | "comparison" | "spec" | "page"), title?: string, data?: Array<{ path?: string; artifactRef?: string; inline?: unknown; name?: string }>, locale?: string, revise?: { artifactRef: string; instructions: string }, maxIterations?: number (integer 1..8, default 5) }`.
  - Выход: `{ status: "passed" | "passed_with_warnings" | "best_effort" | "failed", artifact?: { path: string, title: string, mediaType: "text/html", sha256: string }, report?: { path: string }, iterations: number, summary: string, childRunId: string }`.
- **Обоснование класса риска `read` (сверка с кодовой базой cortex):**
  - В `@megabrain/contracts/cortex` перечень `RiskClass` строго фиксирован: `read | write | external | irreversible` (классов `low`/`medium` нет).
  - В `src/modules/authz/approval.ts` действует правило `defaultApproval(risk) = risk === 'read' ? 'never' : 'always'`. Если назначить инструментам `page.*` класс `write`, то `grantedApproval('write', 'never')` даст `'always'`, что вызовет десятки запросов подтверждения пользователем на каждый шаг цикла генерации и проверки страницы.
  - При этом все операции `page.*` исполняются в эфемерной сетево-изолированной песочнице без доступа в интернет, без MCP, без `fs.*` и без изменения существующих пользовательских файлов (результат пишется только в новый артефакт запуска `artifacts/page-builder/{runId}/`). По семантике концепта 4.4 («отсутствие внешних побочных эффектов и мутации бизнес-данных, выполнение без согласования») это точно соответствует классу `read`.
  - **Альтернатива:** добавить новый класс риска `low` в `RiskClass` или спец-исключение в `grantedApproval()`. Отвергнута: расширение enum ломает спецификацию `tool-registry` («четыре класса риска») и UI-фильтры во всех трёх репозиториях, а спец-исключение в `grantedApproval()` создаёт скрытый обход модели согласований.
- **Защита и валидация:**
  - `ToolsService.setRiskClass()` отклоняет изменение класса риска для `managedByPlatform = true` с `403 platform_tool_immutable`.
  - `ToolsService.register()` (`POST /internal/v1/tools`) принимает опциональное `systemOnly?: boolean` из `ToolRegistration.tools[]`, при первичной регистрации сохраняет его, а при повторной регистрации воркером существующей пары `(name, version)` с той же очередью сохраняет `systemOnly`, `autoAttach`, `managedByPlatform` и `riskClass`; при конфликте очереди по-прежнему возвращает `409 tool_conflict`.
  - `ToolsService.check()` возвращает `systemOnly` и `autoAttach`; `AgentsService.validate()` (общая для CI и конструктора) отклоняет любую спеку несистемного агента со ссылкой на инструмент `systemOnly = true` (`path: 'tools'`, `tool: 'registry:...'`, `message: 'tool is system-only and can only be assigned to system agents'`).
  - `PolicyAdminController.put()` (`PUT /api/v1/policy`) отклоняет включение защищённых платформенных инструментов (`managedByPlatform = true`) в `deniedTools` с `422 platform_tool_protected` (дополнительно `RunsService.compute()` игнорирует `deniedTools` для `autoAttach = 'client-facing'` на этапе 1).

### Решение 5. Детекция клиентских запусков (`clientFacing`) и автоподключение `page.create@1`

- **Проблема в текущем API:** `AuthorizeRunRequest` содержит `{ runId, userId, agentId, version, parentRunId?, spaceId?, threadId? }`. По этим полям можно отличить `harness` (`agentId === 'harness'`) и Space-запуск (`spaceId !== undefined`), но невозможно отличить пользовательский запуск каталожного агента из `megabrain-client` от фонового запуска по наблюдению (`watch`), расписанию или CI/headless.
- **Решение:**
  - В `AuthorizeRunRequest` (и `AuthorizeRunWithSpaceRequest` в `src/modules/runs/runs.controller.ts`) добавляется опциональное поле `clientFacing?: boolean`.
  - В таблицу `run_grant` добавляется колонка `client_facing boolean NOT NULL DEFAULT false`.
  - Вычисление `isClientFacing` при `POST /internal/v1/runs`:
    1. Если целевой агент системный (`agent.kind === 'system'`, включая `page-builder`) — автоподключение `page.create@1` **никогда не применяется** (защита от рекурсии).
    2. Если `req.clientFacing !== undefined` — используется явное значение (`true` для личного harness, каталожного агента из `megabrain-client` и треда Space; `false` для watch/CI/headless).
    3. Если `req.clientFacing === undefined` (обратная совместимость до выкатки `megabrain-core`) — безопасный fallback: `req.agentId === HARNESS_AGENT_ID || Boolean(req.spaceId)` (т.е. `harness` и Space-треды считаются клиентскими, а прочие farm-запуски без явного флага — fail-closed `false`).
  - Когда `isClientFacing === true`, `agent.kind !== 'system'` и агент `page-builder` имеет `status === 'active'` и `currentVersion !== null`:
    - В эффективный `grant.tools` (до сортировки и вычисления `toolsHash`) автоматически добавляется `{ key: 'page.create@1', approval: 'never', risk: 'read' }` (дедуплицируется, если спека уже указала его явно), без проверки `tool:use:page.create` и без вырезания по `deniedTools`.
    - В `CapabilityTokenClaims` добавляется опциональный claim `can_run_agents: ['page-builder']` (если у спеки были другие делегируемые цели, объединяется без дублей).
  - При `POST /internal/v1/runs/:runId/renew` и `/upgrade` cortex берёт `run.clientFacing` из `run_grant` и заново проверяет актуальный статус `page-builder`: если `page-builder` был остановлен экстренным отключением, `page.create@1` и `can_run_agents: ['page-builder']` немедленно исчезают из продлённого токена.
- **Альтернатива:** выводить клиентский режим по префиксу `runId` (например `harness/...` vs `watch/...`). Отвергнута: формат `runId` — деталь исполнения `megabrain-core` и может меняться; явный булев флаг `clientFacing` прозрачен, валидируется Zod и устойчив к эволюции.

### Решение 6. Авторизация дочернего запуска `page-builder` (исключение `narrowToParent`) и суженный токен

- **Почему нельзя использовать стандартное пересечение с `parentTools` (`narrowToParent`):** в `RunsService.compute()` (и в `cortex-stub` `narrowToParent`) обычный дочерний запуск получает `specTools ∩ parentTools`. Для системного агента `page-builder` (`kind = 'system'`) это правило сломало бы делегирование, потому что у родителя нет `systemOnly`-инструментов `page.write_files@1..page.review@1` — у родителя есть только делегирующий `page.create@1`. Поэтому для `page-builder` вводится явное контролируемое правило делегирования (исключение из `narrowToParent`), синхронизированное с `megabrain-core` (концепт megabrain2 §11.5.1).
- **Контракт запроса:** `AuthorizeRunRequest` расширяется опциональным полем `dataSources?: string[]` (до 100 путей). Каждый путь валидируется по правилам `SpacePath` (без ведущего `/`, без `.` и `..`, без управляющих символов, только префиксы `inbox/`, `docs/`, `artifacts/`; `.derived/` запрещён). Список сохраняется в `run_grant.delegated_data_sources` (`jsonb NULL`) для воспроизведения при `renew`.
- **Алгоритм авторизации для `agent.kind === 'system'` (`page-builder`):**
  1. Проверка пользователя (`StatusEnum.active`) и самого агента `page-builder` (`status === 'active'`, `currentVersion !== null`, запрошенная версия опубликована). При `status === 'stopped'` — немедленный отказ `403 agent_stopped`.
  2. **Проверка инициатора:**
     - Если передан `parentRunId`:
       - Найти `parent` в `run_grant`; если не найден или `parent.userId !== userId` → `404 not_found`.
       - Если `parent.agentId === 'page-builder'` (или родительский агент имеет `kind === 'system'`) → `403 forbidden` (`recursion_forbidden`: рекурсия запрещена).
       - Загрузить последний `RunPermissionSet` родителя; если в `tools` нет `page.create@1` → `403 forbidden` («родительский запуск не авторизован для вызова page.create»).
       - Если задан `req.spaceId` или `parent.spaceId`: они MUST совпадать (`(req.spaceId ?? null) === (parent.spaceId ?? null)` → иначе `403 forbidden`), Space активен, пользователь имеет роль `owner` или `editor` в `SpaceMember`. Проверка `SpaceAgent` **пропускается** (аналогично `HARNESS_AGENT_ID`), т.к. `page-builder` — системный агент, доступный через `page.create` в любом активном Space.
     - Если `parentRunId` НЕ передан:
       - Допускается только прямой клиентский запуск из каталога при явном `req.clientFacing === true` (и проверке активного Space + роли `owner|editor`, если задан `spaceId`); любой headless/watch-запрос без `parentRunId` и без `clientFacing === true` отклоняется `403 forbidden`.
  3. **Расчёт суженного набора прав (`computeSystemAgentGrant` без пересечения `narrowToParent`):**
     - Разрешается ровно объявленный в спеке `page-builder` набор: 7 `systemOnly`-инструментов `page.*@1` (`approval: 'never'`, `risk: 'read'`, без пересечения с `parentTools` и без требования ручного `tool:use:page.*`).
     - Явный блоклист (defense-in-depth): в набор `page-builder` **никогда** не попадают `page.create@1`, `space.read@1`, `space.save_artifact@1`, `space.delete@1`, инструменты с префиксом `fs.*`, инструменты с `queue === 'device'`, любые `mcp:*` и `web.fetch*`.
     - Вспомогательные системные инструменты `image.analyze` и `skill.load` подключаются самим runtime `megabrain-core` из `SYSTEM_TOOLS` (т.к. `spec.skills` непуст, а `image.analyze` включён в runtime); при этом `capabilities: { canCreateWatch: false, canRunAgents: [] }` гарантирует, что runtime не выдаст `page-builder` инструменты `run_agent`, `list_agents` и `create_watch`.
     - Лимиты: `min(page-builder spec limits, user role limits, tenant policy)`.
  4. **Выдача суженного токена (`CapabilityTokenClaims`):**
     - `tools`: ровно 7 системных инструментов `page.*@1` (либо `tools_hash`, если превышен порог).
     - `can_run_agents`: отсутствует (не может делегировать дальше).
     - `space_access`: `{ read: validatedDataSources, writePrefix: "artifacts/page-builder/{runId}/" }` (при отсутствии `dataSources` → `read: []`).
     - Если есть `spaceId`: `space_id: "shared:{spaceId}"`, `space_role: "agent"` (строго суженная роль агента вместо `editor`/`owner`).
  5. **Продление (`renew`):** повторно проверяет статус пользователя, статус `page-builder` (`403 agent_stopped` при остановке), актуальность родительских прав (`page.create@1` при наличии `parentRunId`) и Space-доступа, перевыпускает токен с тем же `delegatedDataSources` из `run_grant`.

### Решение 7. Расширения межрепозиторного контракта `@megabrain/contracts/cortex`

Все изменения строго аддитивные (обратно совместимые):
1. `ToolRegistration.tools[]` (и `TOOL_QUEUES` в `tool-classes.ts`): добавить `'sandbox'` в `queue` и опциональное `systemOnly: z.boolean().optional()` на элементах регистрации.
2. `AuthorizeRunRequest`: добавить опциональные поля:
   - `clientFacing: z.boolean().optional()`
   - `dataSources: z.array(SpacePath).max(100).optional()` (только `inbox/`, `docs/`, `artifacts/` — без `.derived/`).
3. `CapabilityTokenClaims`: добавить опциональные claims:
   - `can_run_agents: z.array(z.string().min(1)).optional()`
   - `space_access: z.object({ read: z.array(z.string().min(1)), writePrefix: z.string().min(1) }).optional()`
   - При отсутствии значений поля не сериализуются в JWT, поэтому существующий эталон `EXAMPLE_CAPABILITY_CLAIMS_LIST` и тест `capability-token-doc.spec.ts` остаются побайтно неизменными.
4. `AvailableAgents.agents[]`: добавить опциональные поля `origin: z.enum(['tenant', 'platform']).optional()` и `kind: z.enum(['custom', 'system']).optional()`.
5. Константа `PAGE_BUILDER_AGENT_ID = 'page-builder'` и `PAGE_CREATE_TOOL_KEY = 'page.create@1'` (рядом с `HARNESS_AGENT_ID`).

### Решение 8. Admin Console, Agent Builder и наблюдаемость

Поскольку `megabrain-client` не отображает списки инструментов агентов, вся визуализация заблокированного `page.create@1` («Предоставлен платформой») и `systemOnly`-инструментов `page.*` сосредоточена исключительно в Cortex Admin Console и Agent Builder.

- **API консоли (`ConsoleController`, `AgentsAdminController`, `BuilderController`, `RoleAccessController`):**
  - `GET /api/v1/admin/agents`, `GET /api/v1/agents`, `GET /api/v1/admin/agents/:id/builder`: возвращают `origin`, `kind`, `source`; для `page-builder` `owner` = `'platform'`.
  - Новый read-only эндпоинт `GET /api/v1/admin/agents/:agentId/versions/:version/content` (или расширение `summary` для `source = 'platform'`): отдаёт тексты инструкций и 7 навыков из `BlobStore` (с fallback на локальный бандл при `DisabledBlobStore`) для экрана просмотра `page-builder` в конструкторе.
  - `GET /api/v1/admin/tools` и `GET /api/v1/tools`: возвращают `systemOnly`, `autoAttach`, `managedByPlatform`, `inputSchema`, `outputSchema`.
  - `GET /api/v1/admin/agents/builder/catalog`:
    - Исключает инструменты с `systemOnly === true`.
    - Помечает `page.create@1` флагами `autoAttach: 'client-facing'`, `locked: true`.
    - Исключает агентов с `kind === 'system'` из списка `agents` (группа «Агенты» для ручного `canRunAgents`).
  - `GET /api/v1/admin/permission-catalog` (`RoleAccessController`): исключает `agent:publish:page-builder`, `agent:run:page-builder` и `tool:use:page.*` для платформенных инструментов (`managedByPlatform = true`), чтобы администратор не видел неработающих переключателей в редакторе ролей.
- **UI админ-консоли (`admin/`):**
  - `admin/components/sections/agents.tsx`: в строке списка и в карточке `AgentCard` для `kind === 'system'` отображается бейдж «Системный агент платформы» с иконкой `Lock`, скрываются кнопки «Удалить» (`agent-delete`, `agent-card-delete`), «Опубликовать» (`version-publish`), кнопка перехода в конструктор меняет текст на «Просмотреть в конструкторе», а кнопки «Остановить» / «Включить» (`admin:agents:stop`) и вкладка «Сессии и телеметрия» работают в полном объёме.
  - `admin/components/sections/tools.tsx`: в списке встроенных инструментов для `autoAttach === 'client-facing'` показывается бейдж «Предоставлен платформой» (с `Lock`), для `systemOnly === true` — бейдж «Только системный агент»; переключатели класса риска `Pills` и кнопка «Роли» для `managedByPlatform === true` заблокированы/скрыты.
  - `admin/components/builder/editor.tsx` и `sections.tsx`:
    - При `summary.kind === 'system'` (`summary.source === 'platform'`) открывается специальный компонент `PlatformAgentView` (только чтение: бейдж «Системный агент платформы», инструкции, 7 навыков, список инструментов, история версий, без кнопки «Перевести в конструктор», без автосохранения, помощника, публикации и отката).
    - При редактировании пользовательского агента в разделе «Инструменты» строка `page.create@1` отображается отмеченной и заблокированной с бейджем «Предоставлен платформой», исключена из группового снятия галочек `toggleGroup` и не попадает в список «Стало опаснее» (`riskDelta`).
  - Все новые UI-строки добавляются в словарь локализации `admin/lib/i18n/` и проверяются `admin/lib/i18n/i18n.test.ts`.
- **Наблюдаемость:** `ObservabilityIngestService` уже связывает дочерние запуски с родителем через `run_grant.parentRunId` и фильтрует события строго по `parseTier1AgentEvent` (запрещая любые поля содержимого вроде `prompt`, `input`, `output`, `content`, `files`). Таким образом, телеметрия `page-builder` (число запусков, итераций, токенов, длительность, `artifactPath`, дочерняя связь в трассе родителя) работает без раскрытия содержимого HTML или данных пользователя.

## Risks / Trade-offs

- **[Риск] Рассинхрон схемы `@megabrain/contracts` между `megabrain-core` и `megabrain-cortex`** → В `megabrain-cortex` все новые поля (`clientFacing`, `dataSources`, `can_run_agents`, `space_access`, `origin`, `kind`, очередь `sandbox`) вводятся обратно совместимо и временно расширяются поверх Zod-схем в контроллерах (как уже сделано с `AuthorizeRunWithSpaceRequest` в `runs.controller.ts`) до совместного обновления пакета `@megabrain/contracts`.
- **[Риск] Остановка `page-builder` не успевает мгновенно убрать `page.create@1` из уже выданного токена родительского запуска до его продления** → При вызове `page.create` runtime всегда обращается к `POST /internal/v1/runs` для старта дочернего `page-builder`, где cortex синхронно проверяет `page-builder.status === 'active'` и немедленно отказывает с `403 agent_stopped`; плюс событие `agent.stopped` в `mb.cortex.events` позволяет runtime отменить уже идущие дочерние workflow.
- **[Риск] Повторный старт cortex с новым релизом при остановленном `page-builder` мог бы случайно вернуть его в `active`** → `PlatformAgentsBootstrapService` обновляет только `currentVersion`, `title`, `description` и `platformSpecSha256`, никогда не изменяя колонку `status` у существующей записи `page-builder`.
- **[Риск] Загрузка 7 навыков и инструкций в S3 на старте при недоступном S3 может уронить запуск реплики** → На старте при `BlobStoreDisabledError` (dev/тесты без S3) bootstrap завершается без ошибки; в production при сбое S3 транзакция откатывается (предыдущая версия остаётся действующей), ошибка логируется, а bootstrap можно безопасно повторить идемпотентно.
- **[Риск] Прямой SQL или забытый новый эндпоинт может удалить или изменить `page-builder`** → Эшелонированная защита: единый guard `assertMutableAgent` в сервисах, скрытие действий в UI и триггер `agent_system_no_delete` на уровне Postgres.

## Migration Plan

1. **Контракты:** согласовать и обновить `@megabrain/contracts/cortex` (очередь `sandbox`, `clientFacing`, `dataSources`, `can_run_agents`, `space_access`, `origin`, `kind`).
2. **Миграция БД (`1797200000000-GenericPageAgent.ts`):**
   - Добавить колонки и constraints на `agent`, `builtin_tool`, `run_grant`; создать триггер `agent_system_no_delete`.
   - Идемпотентно вставить/обновить 8 строк `page.*@1` в `builtin_tool` (`ON CONFLICT (name, version) DO UPDATE`).
3. **Выкатка `megabrain-cortex`:** при старте приложения `PlatformAgentsBootstrapService` под advisory-локом идемпотентно создаёт/обновляет `page-builder` v1 и загружает инструкции + 7 навыков в S3. Старые воркеры `megabrain-core` продолжают работать (fallback `clientFacing` для `harness` и Space).
4. **Выкатка `megabrain-core` и `megabrain-client`:** runtime начинает передавать `clientFacing` и `dataSources`, исполнять `page.create@1` и песочницу `sandbox`, клиент отображает HTML-артефакт в split-view.
5. **Откат:** миграция имеет обратимый `down()` (снимает триггер, удаляет добавленные колонки и системную запись `page-builder` после снятия триггера). При необходимости оперативно остановить функциональность в проде достаточно выполнить экстренную остановку `POST /api/v1/agents/page-builder/stop` без отката схемы БД.

## Open Questions

- **Прямой запуск `page-builder` из каталога клиента на этапе 1:** текущий дизайн разрешает оба пути — делегированный вызов через `page.create` (`parentRunId` обязателен для передачи `dataSources`) и прямой клиентский запуск (`clientFacing = true`, без `parentRunId`, с `space_access.read = []`), строго запрещая headless/watch и рекурсию. Командам `megabrain-core` и `megabrain-client` стоит подтвердить, планируется ли в UI клиента открывать прямой чат с `page-builder` на этапе 1 или только показывать его в каталоге с бейджем (если прямой чат не нужен, флаг прямого запуска можно закрыть на этапе реализации без изменения схемы токена).
- **Смена модели по умолчанию после первичного bootstrap:** `page-builder` v1 фиксирует модель из `LlmService` на момент первого bootstrap (fallback `deepseek/deepseek-chat`). Если клиент позже переключит LLM-провайдера по умолчанию в «Настройки системы → Подключения LLM», требуется согласовать с `megabrain-core`, будет ли runtime подставлять дефолтную модель установки для системного агента или cortex должен выпускать новую версию `page-builder` при смене дефолтной LLM-модели.
