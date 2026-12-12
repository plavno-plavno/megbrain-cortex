# Design: Платформенные инструменты `doc.create@1`, `doc.read@1`, `doc.edit@1` в `megabrain-cortex`

## Context

Мотивация и состав изменений описаны в [proposal.md](./proposal.md), поведенческие требования — в дельта-спеках `specs/{tool-registry,run-authorization,admin-console}/spec.md`.

### Текущее состояние кодовой базы `megabrain-cortex`

После реализации `generic-page-agent` и `collaborative-spaces` в cortex уже присутствует инфраструктура платформенных инструментов, на которую опирается Path B для `.docx`:

- **Модель `BuiltinTool` (`src/modules/tools/builtin-tool.entity.ts`):** таблица `builtin_tool` уже содержит колонки `systemOnly` (`boolean`), `autoAttach` (`'none' | 'client-facing'` — именно через дефис), `managedByPlatform` (`boolean`), `inputSchema` (`jsonb`), `outputSchema` (`jsonb`); тип `ToolQueue` из `@megabrain/contracts/cortex` уже включает очередь `'docs'`.
- **Защита реестра и политики (`src/modules/tools/tools.service.ts`, `src/modules/runs/runs.controller.ts`, `src/modules/console/role-access.controller.ts`):**
  - `ToolsService.setRiskClass()` уже отклоняет изменение класса риска любого инструмента с `managedByPlatform = true` с кодом `403 platform_tool_immutable`.
  - `ToolsService.register()` при повторной регистрации существующей пары `(name, version)` через `POST /internal/v1/tools` с той же очередью пропускает запись (`unchanged += 1`), сохраняя `managedByPlatform`, `autoAttach`, `riskClass`, `inputSchema`, `outputSchema`, а при смене очереди откатывает транзакцию с `409 tool_conflict`.
  - `PolicyAdminController.put()` (`PUT /api/v1/policy`) уже загружает все записи `BuiltinTool` с `{ managedByPlatform: true }` и отклоняет любое совпадение в `deniedTools` (точное `name@version`, голое `name`, префикс `registry:` или маска `*`) с кодом `422 platform_tool_protected`.
  - `RoleAccessController.catalog()` (`GET /api/v1/admin/permission-catalog`) уже исключает все записи с `t.managedByPlatform === true`.
- **Точки, где логика пока жёстко привязана только к `page.create@1`:**
  1. `src/modules/tools/platform-tools.ts` экспортирует только `PLATFORM_PAGE_TOOLS` (8 инструментов `page.*@1`) и `PLATFORM_TOOL_RELEASE`.
  2. `src/modules/runs/runs.service.ts` в `compute()` проверяет только один константный ключ `PAGE_CREATE_TOOL_KEY` (`autoAttachPageCreate`) вместо обобщённого чтения активных `autoAttach === 'client-facing'` инструментов из `builtin_tool`, а `isForbiddenPageBuilderTool()` не упоминает `doc.*` / очередь `docs`.
  3. `src/modules/agents/builder/risk.ts` (`riskDelta`, строка 61) пропускает только `if (t.key === PAGE_CREATE_TOOL_KEY) continue;`.
  4. `admin/lib/builder/diff.ts` (`dangers`, строка 126) содержит жёсткий `PLATFORM_LOCKED_TOOLS = new Set(["registry:page.create@1", "page.create@1"])`.
  5. `src/modules/agents/builder/builder.service.ts` (`catalog`, строка 507) уже опирается на `t.autoAttach === 'client-facing'`, но сохраняет избыточную проверку `|| key === PAGE_CREATE_TOOL_KEY`.
- **UI админ-консоли (`admin/components/sections/tools.tsx`, `admin/components/builder/sections.tsx`, `admin/components/builder/editor.tsx`):** отображение бейджа «Предоставлен платформой» (`tool-platform-badge`), блокировка переключателя класса риска, скрытие кнопки «Роли» и отображение заблокированных чекбоксов (`tool.locked`) в конструкторе уже управляются полями `autoAttach === 'client-facing'`, `managedByPlatform` и `locked`, приходящими из API.
- **Ролевая модель Space (`RunsService.admitSpace`):** при наличии `spaceId` проверяется `space.status === 'active'`, членство пользователя и роль `owner | editor` (`viewer` получает `403 forbidden`) на `authorize`, `renew` и `upgrade`.

### Совместимость с активными незаархивированными OpenSpec change

| Активный change | Статус | Пересечение с `docx-editor` | Как согласуем |
|---|---|---|---|
| `generic-page-agent` | 10/11 (код в репо, не заархивирован) | Модифицирует `tool-registry`, `run-authorization`, `admin-console`, добавляет миграцию `1797200000000-GenericPageAgent.ts` и 8 инструментов `page.*@1` | Все 3 дельта-спеки `docx-editor` оформлены через `## ADDED Requirements`, чтобы обе ветки архивировались в любом порядке без перезаписи общих требований. Миграция `1797300000000-StructuredDocxTools.ts` идёт строго после `1797200000000-GenericPageAgent.ts`. Автоподключение `page.create@1` сохраняет привязку к активности `page-builder` и `can_run_agents`. |
| `collaborative-spaces` | complete (не заархивирован) | Добавляет `admitSpace`, `spaceId`, `space_role` в `run-authorization` | Не модифицируем базовые требования `run-authorization`; явно специфицируем и тестируем, что `admitSpace` блокирует `viewer` (`403 forbidden`) для запусков с `doc.*@1`. |
| `agent-builder` | complete (не заархивирован) | `BuilderService`, `riskDelta`, `admin/lib/builder/diff.ts`, UI конструктора | Требования к UI конструктора размещены в `specs/admin-console/spec.md` (как в `generic-page-agent`), а `riskDelta` и `dangers` обобщаются на все `autoAttach = 'client-facing'` инструменты. |
| `run-version-rollback` | 2/3 | `RunsService.upgrade()` | Обобщённый расчёт в `RunsService.compute()` автоматически работает и в `upgrade()`, сохраняя семантику `dropped` при переходе версии. |
| `cortex-mcp-server` | 19/20 | Проксирует админ-маршруты инструментов и политики | Защита `403 platform_tool_immutable` и `422 platform_tool_protected` действует на уровне сервисов и контроллеров, автоматически распространяясь на MCP. |

## Goals / Non-Goals

**Goals:**
- Идемпотентно и обратимо зарегистрировать `doc.create@1`, `doc.read@1`, `doc.edit@1` в `builtin_tool` с точными JSON Schema дескрипторами, согласованными с `@megabrain/docx-kit` и `@megabrain/activities` в `megabrain-core`.
- Обобщить механизм автоподключения в `RunsService` с единичного `page.create@1` на все активные платформенные инструменты `autoAttach = 'client-facing'`, сохранив полную изоляцию `page-builder` и фоновых запусков, независимость `doc.*@1` от экстренной остановки `page-builder` и учёт `TenantPolicy.deniedTools`.
- Устранить все оставшиеся жёсткие упоминания одного `page.create@1` в расчёте рисков конструктора (`risk.ts`, `diff.ts`, `builder.service.ts`) и покрыть E2E-тестами отображение всех 4 автоподключаемых инструментов в Admin Console и Agent Builder.
- Актуализировать концепт `megabrain-cortex-concept.md` и контрактные документы `tool-registration.md`, `capability-token.md` без нарушения существующих doc-тестов.

**Non-Goals:**
- Создание нового системного агента `doc-builder` (отложено на этап 2+; Path B использует прямые инструменты очереди `docs`).
- Реализация ядра `DocBlueprint`, компиляции/разбора `.docx`, визуального QA (`soffice`/`pdftoppm`/VLM), бинарного Space API `encoding: "base64"` / `expectedSha256` и воркеров `tools-docs` (зона ответственности `megabrain-core`).
- Реализация редактора и split-view превью `.docx` в десктоп-клиенте (зона ответственности `megabrain-client`).
- Корпоративный реестр `.docx`-шаблонов, политики стилей Word, approval workflow правок `.docx` и tenant opt-out платформенных инструментов через `deniedTools` (отложено на этап 2+, см. [proposal.md](./proposal.md)).

## Decisions

### Решение 1. Регистрация `doc.create@1`, `doc.read@1`, `doc.edit@1` в `platform-tools.ts` и миграции `1797300000000-StructuredDocxTools.ts`

- **Состав 3 новых платформенных инструментов (очередь `docs`, релиз `PLATFORM_DOC_RELEASE = 'platform:docx-editor@1'`):**

| Ключ реестра | `queue` | `riskClass` | `systemOnly` | `autoAttach` | `managedByPlatform` | Назначение |
|---|---|---|---|---|---|---|
| `registry:doc.create@1` | `docs` | `read` | `false` | `client-facing` | `true` | Создаёт структурированный `.docx` из `DocBlueprint` v1, выполняет проверки и опциональный визуальный QA, сохраняет в Space (`artifacts/` или `docs/`). |
| `registry:doc.read@1` | `docs` | `read` | `false` | `client-facing` | `true` | Скачивает `.docx` из Space с соблюдением грантов и возвращает структуру блоков с устойчивыми `id`, `sha256`, `fidelity`, `warnings` и `untrusted: true`. |
| `registry:doc.edit@1` | `docs` | `read` | `false` | `client-facing` | `true` | Читает `.docx`, проверяет `expectedSha256`, атомарно применяет `ops` (`applyDocPatch`), компилирует и записывает новую версию в Space. |

- **Экспорты `src/modules/tools/platform-tools.ts`:**
  - Константы ключей: `DOC_CREATE_TOOL_KEY = 'doc.create@1'`, `DOC_READ_TOOL_KEY = 'doc.read@1'`, `DOC_EDIT_TOOL_KEY = 'doc.edit@1'`, `PLATFORM_DOC_TOOL_KEYS = [DOC_CREATE_TOOL_KEY, DOC_READ_TOOL_KEY, DOC_EDIT_TOOL_KEY] as const`.
  - Константа релиза: `PLATFORM_DOC_RELEASE = 'platform:docx-editor@1'` (не меняет `PLATFORM_TOOL_RELEASE = 'platform:generic-page-agent@1'`).
  - Массивы сидов: `PLATFORM_DOC_TOOLS: readonly PlatformToolSeed[]` (3 записи), `PLATFORM_TOOLS: readonly PlatformToolSeed[] = [...PLATFORM_PAGE_TOOLS, ...PLATFORM_DOC_TOOLS]` (11 записей) и производный `PLATFORM_CLIENT_FACING_TOOL_KEYS` (`page.create@1`, `doc.create@1`, `doc.read@1`, `doc.edit@1`).
- **JSON Schema дескрипторы (`inputSchema` / `outputSchema`), согласованные с `megabrain-core` (`docx-kit` и `docx-agent-tools`):**
  - `DOC_CREATE_INPUT_SCHEMA`: `type: 'object'`, `additionalProperties: false`, `required: ['blueprint']`, свойства:
    - `blueprint` (`object`, `required: ['version', 'meta', 'blocks']`, `version: { const: 1 }`, `meta`, `page`, `headerFooter`, `theme` (`corporate | minimal | legal`), `blocks` `array` `minItems: 1`, `maxItems: 2000`);
    - `slug` (`string`, `minLength: 1`, `maxLength: 120`, опциональное имя файла без расширения);
    - `targetPath` (`string`, `minLength: 1`, `maxLength: 1024`, опциональный путь в `docs/` вместо `artifacts/{agent}/{run}/`);
    - `verifyVisual` (`boolean`, `default: true`, опциональное отключение визуального QA).
  - `DOC_CREATE_OUTPUT_SCHEMA`: `type: 'object'`, `additionalProperties: false`, `required: ['path', 'title', 'sha256', 'wordCount', 'sectionsCount', 'visualStatus']`, свойства: `path`, `title`, `sha256` (`^[0-9a-f]{64}$`), `pageCount` (`integer >= 1`), `wordCount` (`integer >= 0`), `sectionsCount` (`integer >= 0`), `visualStatus` (`enum: ['passed', 'skipped', 'warnings']`), `visualIssues` (`array` строк), `artifact` (`object`: `path`, `title`, `mediaType` = `'application/vnd.openxmlformats-officedocument.wordprocessingml.document'`, `sha256`).
  - `DOC_READ_INPUT_SCHEMA`: `type: 'object'`, `additionalProperties: false`, `required: ['path']`, свойства: `path` (`string`, путь в `inbox/`, `docs/` или `artifacts/`), `versionId` (`string`, опционально).
  - `DOC_READ_OUTPUT_SCHEMA`: `type: 'object'`, `additionalProperties: false`, `required: ['path', 'sha256', 'fidelity', 'warnings', 'untrusted', 'meta', 'blocks']`, свойства: `path`, `sha256` (`^[0-9a-f]{64}$`), `fidelity` (`enum: ['lossless', 'imported']`), `warnings` (`array` из `smartart | floating_shapes | macros | track_changes | comments | unsupported_elements`), `untrusted` (`const: true`), `meta` (`object`), `page` (`object`), `headerFooter` (`object`), `theme` (`string`), `blocks` (`array` объектов с обязательными `id` и `type`).
  - `DOC_EDIT_INPUT_SCHEMA`: `type: 'object'`, `additionalProperties: false`, `required: ['path', 'expectedSha256', 'ops']`, свойства: `path` (`string`), `expectedSha256` (`string`, `^[0-9a-f]{64}$`), `ops` (`array`, `minItems: 1`, `maxItems: 200`, объекты с полем `op` из `replace_section | replace_block | insert_after | insert_before | append | delete_block | update_table | set_meta | set_page | set_header_footer | set_theme`), `verifyVisual` (`boolean`, `default: true`).
  - `DOC_EDIT_OUTPUT_SCHEMA`: `type: 'object'`, `additionalProperties: false`, `required: ['path', 'sha256', 'versionId', 'appliedOps', 'visualStatus']`, свойства: `path`, `sha256` (`^[0-9a-f]{64}$`), `versionId` (`string`), `appliedOps` (`integer >= 1`), `visualStatus` (`enum: ['passed', 'skipped', 'warnings']`), `visualIssues` (`array` строк), `artifact` (`object`).
- **Обоснование класса риска `read`:** как и для `page.create@1` (см. `generic-page-agent/design.md`, решение 4), в `@megabrain/contracts/cortex` допустимы ровно 4 класса риска (`read | write | external | irreversible`), и в `src/modules/authz/approval.ts` `defaultApproval('read') === 'never'`, а для `write` — `'always'`. Инструменты `doc.*@1` не имеют внешних сетевых эффектов, не вызывают MCP и локальную ФС устройства, работают строго внутри Space по грантам и ролям `owner | editor` с версионированием S3, защитой от конкурентных перезаписей `expectedSha256` и лимитом 10 MiB. Фиксированный класс `read` обеспечивает плавную работу без лишних HITL-подтверждений на каждую правку блока; полноценный approval workflow правок `.docx` вынесен на этап 2+.
- **Обратимая миграция `src/database/migrations/1797300000000-StructuredDocxTools.ts`:**
  - `up(q)`: цикл по `PLATFORM_DOC_TOOLS` с параметризованным `INSERT INTO "builtin_tool" (...) VALUES (...) ON CONFLICT ("name", "version") DO UPDATE SET "queue" = EXCLUDED."queue", "description" = EXCLUDED."description", "riskClass" = EXCLUDED."riskClass", "systemOnly" = EXCLUDED."systemOnly", "autoAttach" = EXCLUDED."autoAttach", "managedByPlatform" = EXCLUDED."managedByPlatform", "inputSchema" = EXCLUDED."inputSchema", "outputSchema" = EXCLUDED."outputSchema", "release" = EXCLUDED."release", "updatedAt" = now()`. DDL-изменений нет, так как все колонки уже созданы миграцией `1797200000000-GenericPageAgent.ts`.
  - `down(q)`: точечное удаление только 3 записей:
    ```sql
    DELETE FROM "builtin_tool"
     WHERE ("name" = 'doc.create' AND "version" = 1)
        OR ("name" = 'doc.read'   AND "version" = 1)
        OR ("name" = 'doc.edit'   AND "version" = 1);
    ```
    Инструменты `page.*@1` и обычные инструменты воркеров при откате не затрагиваются.
- **Альтернатива:** не писать миграцию и ждать регистрации `doc.*@1` от воркеров через `POST /internal/v1/tools`. Отвергнута: служебная регистрация воркеров создаёт записи с `riskClass = null`, `autoAttach = 'none'`, `managedByPlatform = false`, что требует ручного вмешательства администратора на каждой установке и ломает автоматическую доступность из коробки.

### Решение 2. Единая политика защиты платформенных инструментов на этапе 1

- Все 3 инструмента имеют `managedByPlatform = true`, благодаря чему без дублирования кода автоматически попадают под существующие инварианты cortex (введённые в `generic-page-agent`):
  1. `ToolsService.setRiskClass()` → `403 platform_tool_immutable` при попытке сменить класс риска.
  2. `ToolsService.register()` → при повторной регистрации воркером очереди `docs` возвращает `unchanged` с сохранением `managedByPlatform`, `autoAttach`, `riskClass`, `inputSchema`, `outputSchema`; при передаче другой очереди возвращает `409 tool_conflict`.
  3. `PolicyAdminController.put()` (`PUT /api/v1/policy`) → `422 platform_tool_protected` при попытке добавить `doc.create@1`, `doc.read@1`, `doc.edit@1`, их короткие имена, формы с префиксом `registry:` или маски (`doc.*`, `*`) в `tenant_policy.deniedTools`.
  4. `RoleAccessController.catalog()` (`GET /api/v1/admin/permission-catalog`) → не выдаёт `tool:use:doc.create`, `tool:use:doc.read`, `tool:use:doc.edit` для ручной раздачи ролям.
- **Защита в глубину в `RunsService.compute()`:** несмотря на запрет `422 platform_tool_protected` в API политики на этапе 1, алгоритм автоподключения в `RunsService.compute()` дополнительно проверяет `!deniedByPolicy(key, policy.deniedTools)` для каждого `autoAttach = 'client-facing'` инструмента. Это гарантирует, что при ручной записи в БД или после включения tenant opt-out на этапе 2+ политика тенанта соблюдается безотказно.
- **Альтернатива:** разрешить добавление `doc.*@1` в `deniedTools` уже на этапе 1, оставив запрет только для `page.create@1`. Отвергнута: создаёт противоречивую семантику поля `managedByPlatform`, нарушает единообразие с `generic-page-agent` и требует списка исключений в `PolicyAdminController`. Единый механизм tenant opt-out для всех платформенных инструментов перенесён на этап 2+.

### Решение 3. Обобщение автоподключения `autoAttach = 'client-facing'` в `RunsService`

- **Метод реестра `ToolsService.listAutoAttach(mode: 'client-facing', m?: EntityManager)`:**
  - Возвращает все строки `builtin_tool`, у которых `autoAttach = mode`, `systemOnly = false` и `riskClass IS NOT NULL`, упорядоченные по `name ASC, version ASC`, в виде `{ ref: toolKey(t), riskClass: t.riskClass, queue: t.queue, managedByPlatform: t.managedByPlatform }[]`.
  - Использование метода `ToolsService` вместо прямого обращения `RunsService` к репозиторию `BuiltinTool` сохраняет модульную инкапсуляцию и упрощает unit-тестирование `RunsService` (включая аккуратную обратную совместимость моков в `runs.service.spec.ts`).
- **Обобщённая логика `RunsService.compute()`:**
  1. Загружает список всех активных клиентских автоподключаемых инструментов `clientFacingTools = await this.tools.listAutoAttach('client-facing', m)` (если `this.tools.listAutoAttach` не задан в изолированном unit-моке, можно безопасно трактовать как пустой или явно настроить во всех моках).
  2. Строит множество всех известных автоподключаемых ключей `autoAttachKeys = new Set(clientFacingTools.map((t) => t.ref))` (плюс `PAGE_CREATE_TOOL_KEY` для гарантии, что `page.create@1` не попадёт в обход, даже если запись отсутствует).
  3. Вычисляет карту доступных к автоподключению инструментов `eligibleAutoAttach = new Map<string, RiskClass>()` (только если `Boolean(input.clientFacing)` и `input.agentId !== PAGE_BUILDER_AGENT_ID`):
     - Для каждого `t` из `clientFacingTools`:
       - если `deniedByPolicy(t.ref, policy.deniedTools)` → пропустить;
       - если `t.ref === PAGE_CREATE_TOOL_KEY` и `!input.pageBuilderActive` → пропустить;
       - иначе добавить `eligibleAutoAttach.set(t.ref, t.riskClass)`.
  4. При обработке `wanted` из `AgentSpec`:
     - если `autoAttachKeys.has(w.key)`:
       - если `!eligibleAutoAttach.has(w.key)` → `dropped.push(w.key)`;
       - `continue;` (инструмент добавляется один раз на шаге 5 без дублирования и без требования `tool:use:*`).
     - Остальные инструменты спеки обрабатываются по существующему правилу пересечения (`available`, `deniedByPolicy`, `parentTools`, `combineApproval`).
  5. Для каждого `[key, risk]` из `eligibleAutoAttach`:
     - добавляет `{ key, approval: 'never', risk }` в `tools`;
     - если `key === PAGE_CREATE_TOOL_KEY`, объединяет `PAGE_BUILDER_AGENT_ID` с `spec.capabilities?.canRunAgents` в `canRunAgents`. Для `doc.create@1`, `doc.read@1`, `doc.edit@1` claim `can_run_agents` не изменяется.
  6. Сортирует `tools` по возрастанию `key` — канонический порядок и расчёт `toolsHash` полностью сохраняются.
- **Продление и обновление версии (`renew`, `upgrade`):**
  - Оба метода уже передают в `compute()` сохранённый в `run_grant.clientFacing` флаг и актуальный `pageBuilderActive`. Обобщённый `compute()` автоматически воспроизводит наличие `doc.create@1`, `doc.read@1`, `doc.edit@1` (и независимость от остановки `page-builder`) на всех `authorize`, `renew` и `upgrade`.
- **Защита в глубину для системного агента `page-builder`:**
  - `computeSystemAgentGrant()` уже использует строгий белый список `PAGE_SYSTEM_TOOL_SET` (7 инструментов `page.*@1`) и никогда не вызывает `compute()`.
  - Дополнительно в `isForbiddenPageBuilderTool(key, queue)` добавляется блокировка `key.startsWith('doc.') || queue === 'docs'`, чтобы даже гипотетическое изменение спеки `page-builder` не смогло выдать ему `doc.*@1`.
- **Контроль ролей Space (`admitSpace`):**
  - В `authorize`, `renew` и `upgrade` при наличии `spaceId` вызывается `admitSpace()`, который проверяет активный статус пространства, членство пользователя и роль `owner | editor` (отказывая `viewer` с `403 forbidden`). Вместе с проверкой `space_role` внутри Space-сервиса (`megabrain-core`) это гарантирует двухуровневую защиту: токен запуска с `doc.create@1`/`doc.edit@1` в Space никогда не будет выдан от имени `viewer`.
- **Альтернатива:** зашить константный массив ключей `[PAGE_CREATE_TOOL_KEY, 'doc.create@1', 'doc.read@1', 'doc.edit@1']` прямо в `RunsService.compute()`. Отвергнута: нарушает принцип единственного источника истины в `builtin_tool`, не позволяет проверять `riskClass !== null` и потребует править `RunsService` при добавлении следующего платформенного инструмента.

### Решение 4. Обобщение отображения и рискового диффа в админ-консоли и конструкторе агентов

- **API каталога конструктора (`src/modules/agents/builder/builder.service.ts`):**
  - В `catalog()` упростить условие до `const locked = t.autoAttach === 'client-facing';` (все 4 инструмента `page.create@1`, `doc.create@1`, `doc.read@1`, `doc.edit@1` получают `locked: true, autoAttach: 'client-facing', managedByPlatform: true`).
- **Серверный расчёт рискового диффа (`src/modules/agents/builder/risk.ts`):**
  - Заменить жёсткую проверку `if (t.key === PAGE_CREATE_TOOL_KEY) continue;` на проверку принадлежности множеству платформенных автоподключаемых инструментов:
    ```ts
    export function riskDelta(
      prev: Side | null,
      next: Side,
      classOf: (toolKey: string) => RiskClass | null,
      lockedPlatformTools: ReadonlySet<string> = PLATFORM_CLIENT_FACING_TOOL_KEY_SET,
    ): RiskChange[]
    ```
  - В `BuilderService` при вызове `riskDelta` передавать актуальное множество ключей `autoAttach === 'client-facing'` из `ToolsService` (с дефолтом `PLATFORM_CLIENT_FACING_TOOL_KEY_SET`, включающим `page.create@1`, `doc.create@1`, `doc.read@1`, `doc.edit@1`).
- **Клиентский расчёт диффа в конструкторе (`admin/lib/builder/diff.ts`):**
  - Обобщить `PLATFORM_LOCKED_TOOLS` до набора всех автоподключаемых платформенных инструментов (`page.create@1`, `doc.create@1`, `doc.read@1`, `doc.edit@1` в формах с префиксом `registry:` и без него), а также опционально принимать множество `lockedKeys?: ReadonlySet<string>` из загруженного каталога (`catalog.groups`), передавая его из `admin/components/builder/editor.tsx` (или `summary`/панели публикации). Таким образом, ни один текущий или будущий `locked`-инструмент каталога не вызовет ложное предупреждение «Стало опаснее».
- **UI раздела «Инструменты» (`admin/components/sections/tools.tsx`) и конструктора (`admin/components/builder/sections.tsx`):**
  - Оба компонента уже рендерят бейдж «Предоставлен платформой» (`testId="tool-platform-badge"` + иконка `Lock`), блокируют `Pills` класса риска и скрывают кнопку «Роли» при `managedByPlatform = true`, а в конструкторе рендерят все `tool.locked` строки с отмеченным отключённым чекбоксом (`disabled`), классом `read` и подписью «без согласования», исключая их из `usable` для массового чекбокса группы «Встроенные».
  - Проверить визуальную группировку/описания `doc.create@1`, `doc.read@1`, `doc.edit@1` и отсутствие новых непереведённых ключей i18n (`admin/lib/i18n/i18n.test.ts`); при добавлении любых пояснительных строк — синхронно обновить все словари `admin/lib/i18n/*.json`.

### Решение 5. Актуализация концептуальной и контрактной документации

- **`docs/concept/megabrain-cortex-concept.md`:**
  - Раздел 4.3 и 6.6: расширить описание автоподключаемых инструментов (`autoAttach = client-facing`) — помимо инструмента делегирования `page.create@1` (привязанного к системному агенту `page-builder`), платформа поставляет прямые клиентские инструменты структурированной работы с документами Word (`doc.create@1`, `doc.read@1`, `doc.edit@1`, очередь `docs`, `riskClass = read`, ссылка на `megabrain2-concept` §11.5.2), доступные всем клиентским запускам независимо от статуса `page-builder`.
  - Раздел 8 и 12: отразить единый механизм защиты и отображения всех `managedByPlatform = true` / `autoAttach = client-facing` инструментов.
- **`docs/contracts/tool-registration.md`:** добавить `doc.create@1`, `doc.read@1`, `doc.edit@1` (`queue = docs`, `autoAttach = client-facing`, `systemOnly = false`, `riskClass = read`, `managedByPlatform = true`) в перечень платформенных инструментов; убедиться, что doc-тест `test/e2e/tool-registration-doc.e2e-spec.ts` проходит без изменений эталонного примера.
- **`docs/contracts/capability-token.md`:** обновить раздел «Как считаются права» — описать обобщённое автоподключение `autoAttach = client-facing` (`page.create@1` + `doc.create@1`, `doc.read@1`, `doc.edit@1`), независимость `doc.*@1` от остановки `page-builder` и сохранение изоляции headless-запусков и `page-builder`; убедиться, что `src/modules/runs/capability-token-doc.spec.ts` проходит без нарушений.

## Risks / Trade-offs

- **[Существующий тест `test/e2e/schema.e2e-spec.ts` проверяет `expect(rows).toHaveLength(8)` для `managedByPlatform = true`]** → Обновить тест в рамках задачи реализации миграции на 11 записей (8 `page.*@1` + 3 `doc.*@1`) с отдельной проверкой каждой из 3 записей `doc.*@1` (очередь `docs`, `riskClass = read`, `autoAttach = client-facing`, наличие `inputSchema`/`outputSchema`).
- **[Unit-моки `ToolsService` в `src/modules/runs/runs.service.spec.ts` не содержат новый метод `listAutoAttach()`]** → Добавить `listAutoAttach` в `ToolsService` и обновить фабрики моков в `runs.service.spec.ts`, проверив все существующие и новые сценарии (`npm test`).
- **[Рассинхронизация JSON-схем `doc.*@1` между `megabrain-cortex` и воркерами `megabrain-core`]** → Схемы в `platform-tools.ts` синхронизируются с контрактами `docx-kit` и `docx-agent-tools` в `megabrain-core` и фиксируются unit-тестами `src/modules/tools/tools.service.spec.ts`.
- **[Некорректный откат миграции `1797300000000-StructuredDocxTools.ts` мог бы удалить записи `page.*@1`]** → В методе `down()` используется точечное условие `WHERE ("name", "version") IN (...)` строго для 3 записей `doc.create@1`, `doc.read@1`, `doc.edit@1`, проверяемое в E2E-тесте `migration:run` / `migration:revert`.
- **[Недопонимание поведения `deniedTools` на этапе 1 vs этапе 2+]** → В `PolicyAdminController` сохраняется строгая защита `422 platform_tool_protected` для всех `managedByPlatform = true` инструментов (полная согласованность с `page.create@1`), а в `RunsService.compute()` одновременно встроена проверка `!deniedByPolicy(...)`, готовая к включению opt-out на этапе 2+.

## Migration Plan

1. **Применение миграции:** выполнить `npm run migration:run` — `1797300000000-StructuredDocxTools.ts` идемпотентно вставит (или обновит по `ON CONFLICT`) 3 записи `doc.create@1`, `doc.read@1`, `doc.edit@1` в `builtin_tool` без блокировок DDL.
2. **Выкатка приложения cortex и консоли:** обновить `megabrain-cortex` и сборку `admin/`; с этого момента новые и продлеваемые клиентские токены (`authorize`/`renew`/`upgrade`) автоматически содержат `doc.create@1`, `doc.read@1`, `doc.edit@1`.
3. **Координация с воркерами `megabrain-core`:** выкатка воркеров очереди `docs` вызывает `POST /internal/v1/tools` с `doc.create@1`, `doc.read@1`, `doc.edit@1` (`queue: 'docs'`), получает `200 { registered: 0, unchanged: 3 }` без потери платформенных флагов.
4. **Откат:** откатить версию `megabrain-cortex` и при необходимости выполнить `npm run migration:revert` — удаляются ровно 3 записи `doc.*@1`, все остальные данные (`page.*@1`, агенты, политики, Space) остаются нетронутыми.
