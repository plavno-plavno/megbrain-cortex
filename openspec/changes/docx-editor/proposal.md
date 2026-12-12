# Proposal: Платформенные инструменты структурированной работы с DOCX (`docx-editor`)

## Why

Пользователи и агенты megabrain2 в клиентских диалогах (личный `harness`, агенты каталога, треды совместных пространств Space) должны создавать, структурно читать и точечно редактировать деловые документы Word (`.docx`) с сохранением форматирования, таблиц и визуального качества вёрстки. Чтобы агенты в `megabrain-core` получали доступ к инструментам `doc.create@1`, `doc.read@1` и `doc.edit@1` автоматически и без ручной раздачи прав на роли (при сохранении строгой изоляции фоновых/headless-запусков, системного `page-builder` и ролевой модели Space), управляющий контур `megabrain-cortex` должен зарегистрировать эти три инструмента как платформенные, обобщить механизм автоподключения `autoAttach = client-facing` в `run-authorization` и обобщить их защищённое отображение в админ-консоли и конструкторе агентов.

## What Changes

- **Реестр платформенных инструментов (`tool-registry`, `src/modules/tools/`, миграция `1797300000000-StructuredDocxTools.ts`):**
  - В `src/modules/tools/platform-tools.ts` и обратимой идемпотентной миграции `src/database/migrations/1797300000000-StructuredDocxTools.ts` (`INSERT ... ON CONFLICT ("name", "version") DO UPDATE`) регистрируются 3 платформенных встроенных инструмента в таблице `builtin_tool`:
    - `registry:doc.create@1` (`queue = 'docs'`, `riskClass = 'read'`, `systemOnly = false`, `autoAttach = 'client-facing'`, `managedByPlatform = true`, JSON Schema дескрипторы входа и выхода);
    - `registry:doc.read@1` (`queue = 'docs'`, `riskClass = 'read'`, `systemOnly = false`, `autoAttach = 'client-facing'`, `managedByPlatform = true`, JSON Schema дескрипторы входа и выхода);
    - `registry:doc.edit@1` (`queue = 'docs'`, `riskClass = 'read'`, `systemOnly = false`, `autoAttach = 'client-facing'`, `managedByPlatform = true`, JSON Schema дескрипторы входа и выхода).
  - Все три инструмента наследуют единый контур защиты платформенных инструментов (`managedByPlatform = true`), действующий в cortex для `page.create@1`:
    - изменение класса риска через `PUT /api/v1/tools/:name/:version/risk-class` отклоняется с `403 platform_tool_immutable`;
    - повторная регистрация воркерами через `POST /internal/v1/tools` с очередью `docs` проходит идемпотентно (`unchanged`) с сохранением всех платформенных признаков и JSON-схем, а попытка перезаписи с другой очередью отклоняется с `409 tool_conflict`;
    - добавление любого из `doc.create@1`, `doc.read@1`, `doc.edit@1` (по точному ключу, имени, с префиксом `registry:` или маской `doc.*`) в `tenant_policy.deniedTools` (`PUT /api/v1/policy`) на этапе 1 отклоняется с `422 platform_tool_protected` — полностью согласовано с защитой `page.create@1`;
    - инструменты исключены из каталога ручного назначения прав ролям (`/api/v1/admin/permission-catalog`) и не требуют ручного гранта `tool:use:doc.*`.
- **Обобщённая авторизация клиентских запусков (`run-authorization`, `src/modules/runs/runs.service.ts`):**
  - Логика автоподключения в `RunsService.compute()` обобщается с единичного `page.create@1` на все активные платформенные инструменты с `autoAttach = 'client-facing'` (`riskClass !== null`, `systemOnly = false`) из `builtin_tool` (`page.create@1`, `doc.create@1`, `doc.read@1`, `doc.edit@1`) с выдачей `approval: 'never'` и класса риска инструмента (`'read'`) для каждого клиентского запуска (`clientFacing = true`, включая личный `harness`, клиентских агентов каталога и треды Space) и дополнительной защитной проверкой `!deniedByPolicy(key, policy.deniedTools)`.
  - Сохраняются все гарантии изоляции и совместимость с `generic-page-agent`:
    - не-клиентские запуски (`clientFacing = false`, watch, CI, headless) и системные агенты (`kind = 'system'`, в том числе `page-builder`) **не получают** `doc.create@1`, `doc.read@1`, `doc.edit@1` (дополнительно `isForbiddenPageBuilderTool` явно блокирует `doc.*` / очередь `docs`);
    - `page.create@1` сохраняет привязку к активности `page-builder` и добавляет `page-builder` в `can_run_agents`, тогда как `doc.create@1`, `doc.read@1`, `doc.edit@1` исполняются напрямую воркерами очереди `docs` (без системного агента), не добавляют записей в `can_run_agents` и остаются доступными клиентским запускам даже при экстренной остановке `page-builder`;
    - пересчёт при `POST /internal/v1/runs/:runId/renew` и `/upgrade` использует сохранённый в `run_grant` признак `clientFacing` и актуальное состояние `builtin_tool` / `tenant_policy`;
    - в совместных пространствах Space контроль ролей `RunsService.admitSpace` допускает запуски только для ролей `owner` и `editor` (`viewer` получает `403 forbidden`), гарантируя, что `doc.create@1` и `doc.edit@1` никогда не будут авторизованы от имени `viewer`.
- **Админ-консоль, Конструктор агентов и документация (`admin-console`, `admin/`, `docs/`):**
  - Обобщение отображения и защиты заблокированных платформенных инструментов: в разделе «Инструменты» (`admin/components/sections/tools.tsx`) и в группе «Встроенные» Конструктора агентов (`admin/components/builder/sections.tsx`, `src/modules/agents/builder/builder.service.ts`) все инструменты с `autoAttach = 'client-facing'` (`page.create@1`, `doc.create@1`, `doc.read@1`, `doc.edit@1`) отображаются с бейджем «Предоставлен платформой» и замком, заблокированным классом риска / скрытым управлением ролями в реестре и несъёмной включённой галочкой (`без согласования`) в конструкторе.
  - Обобщение расчёта рискового диффа («Стало опаснее»): в `src/modules/agents/builder/risk.ts` (`riskDelta`) и `admin/lib/builder/diff.ts` (`dangers`) исключение для платформенных автоподключаемых инструментов распространяется с одного `page.create@1` на все `autoAttach = 'client-facing'` инструменты (`page.create@1`, `doc.create@1`, `doc.read@1`, `doc.edit@1`), чтобы они не вызывали ложных предупреждений о росте риска.
  - Актуализация концептуальной и контрактной документации: `docs/concept/megabrain-cortex-concept.md` (разделы 4.3, 6.6, 8, 12 с перекрёстной ссылкой на новый раздел `megabrain2-concept` 11.5.2), `docs/contracts/tool-registration.md` и `docs/contracts/capability-token.md`.

### Отложено на следующие этапы (этап 2+)

- Выделенный многоитерационный системный агент `doc-builder` (по аналогии с `page-builder`) — на этапе 1 используется архитектура Path B с прямыми платформенными инструментами `doc.create@1`, `doc.read@1`, `doc.edit@1` на очереди `docs`.
- Реестр корпоративных `.docx`-шаблонов на фирменных бланках, управляемый администратором в cortex.
- Политики стилей Word (шрифты, палитры, колонтитулы, макеты) на уровне организации/подразделения в cortex.
- Выделенный процесс согласования правок `.docx` (approval workflow / redline review) и настройка индивидуального отключения (opt-out) платформенных инструментов `page.create@1` и `doc.*@1` в политике тенанта `tenant_policy.deniedTools`.

## Capabilities

### New Capabilities
<!-- Все изменения расширяют существующие доменные capabilities cortex без создания искусственных обёрток. -->

### Modified Capabilities
- `tool-registry`: идемпотентная платформенная регистрация трёх инструментов структурированной работы с DOCX (`doc.create@1`, `doc.read@1`, `doc.edit@1` на очереди `docs`, `riskClass = read`, `autoAttach = client-facing`, `managedByPlatform = true`, с JSON Schema входа/выхода) и единая защита всех платформенных инструментов от смены класса риска (`403 platform_tool_immutable`), перезаписи очереди (`409 tool_conflict`) и запрета в `tenant_policy.deniedTools` (`422 platform_tool_protected`).
- `run-authorization`: обобщённое автоподключение всех активных платформенных инструментов `autoAttach = client-facing` (`page.create@1`, `doc.create@1`, `doc.read@1`, `doc.edit@1`) в токенах клиентских запусков (с сохранением независимости `doc.*@1` от статуса `page-builder`, защитой от выдачи системным агентам и headless/watch/CI запускам, проверкой `deniedTools` и соблюдением ролей Space `owner | editor`).
- `admin-console`: обобщённое отображение всех `autoAttach = client-facing` платформенных инструментов (`page.create@1`, `doc.create@1`, `doc.read@1`, `doc.edit@1`) с бейджем «Предоставлен платформой» и блокировкой изменений в разделе «Инструменты» и в Конструкторе агентов, без ложных срабатываний индикатора «Стало опаснее».

## Impact

- **БД и миграции:** новая обратимая миграция `src/database/migrations/1797300000000-StructuredDocxTools.ts` (идемпотентный `INSERT ... ON CONFLICT` в `builtin_tool` без изменения DDL; откат удаляет только 3 записи `doc.create@1`, `doc.read@1`, `doc.edit@1`).
- **Сервисы и контроллеры cortex:**
  - `src/modules/tools/platform-tools.ts` (`DOC_CREATE_INPUT_SCHEMA`/`OUTPUT_SCHEMA`, `DOC_READ_INPUT_SCHEMA`/`OUTPUT_SCHEMA`, `DOC_EDIT_INPUT_SCHEMA`/`OUTPUT_SCHEMA`, `PLATFORM_DOC_TOOLS`, `PLATFORM_TOOLS`, `DOC_TOOL_KEYS`);
  - `src/modules/runs/runs.service.ts` (обобщение автоподключения активных `autoAttach = 'client-facing'` инструментов в `compute()`, усиление `isForbiddenPageBuilderTool`, воспроизведение в `authorize`/`renew`/`upgrade`);
  - `src/modules/agents/builder/risk.ts` и `src/modules/agents/builder/builder.service.ts` (обобщённый пропуск всех `autoAttach = 'client-facing'` инструментов в `riskDelta` и консистентная пометка `locked` в каталоге конструктора).
- **Межрепозиторная координация:** очередь `docs` уже присутствует в `ToolRegistration` (`@megabrain/contracts/cortex`); ключи `doc.create@1`, `doc.read@1`, `doc.edit@1` и JSON-контракты `DocBlueprint` v1 / операций редактирования согласованы с `megabrain-core` (`packages/docx-kit`, `REGISTRY_QUEUES`, `@megabrain/activities`) и `megabrain-client` (редактор и split-view превью `.docx`).
- **Админ-интерфейс (`admin/`):** `admin/components/sections/tools.tsx`, `admin/components/builder/sections.tsx`, `admin/lib/builder/diff.ts`, `admin/lib/builder/builder.test.ts`, проверка словарей `admin/lib/i18n/*`.
- **Тесты и документация:** `src/modules/tools/tools.service.spec.ts`, `src/modules/runs/runs.service.spec.ts`, `src/modules/agents/builder/risk.spec.ts` (если есть или в `builder`), `test/e2e/schema.e2e-spec.ts`, `test/e2e/tools.e2e-spec.ts`, `test/e2e/page-builder-runs.e2e-spec.ts` / новый `test/e2e/docx-tools-runs.e2e-spec.ts`, `test/e2e/console.e2e-spec.ts`, `test/e2e/agent-builder.e2e-spec.ts`, `test/e2e/admin-console.e2e-spec.ts`, а также `docs/concept/megabrain-cortex-concept.md`, `docs/contracts/tool-registration.md`, `docs/contracts/capability-token.md`.
