# Proposal

## Why

На этапе 3 (`space-context-stage-3`, концепт `megabrain-context-concept.md` §§9.2, 10, 12) агенты в клиентских чатах и тредах Space получают возможность сохранять подборки документов в именованные контексты (`context.save@1`) и делиться ими в другие чаты или Space в режимах `live` и `snapshot` (`context.share@1`), а также сужать поиск по `contextIds[]` в `context.search@1`. Поскольку `megabrain-cortex` является источником правды для реестра встроенных инструментов (`tool-registry`) и расчёта токенов полномочий (`run-authorization`), необходимо зарегистрировать `context.save@1` и `context.share@1` как платформенные инструменты (`riskClass = 'write'`, `autoAttach = 'client-facing'`, `managedByPlatform = true`) и гарантировать в токене полномочий политику согласования `approval: 'always'` для write-инструментов автоподключения (и безусловно `approval: 'always'` для `context.share@1`, т.к. шаринг расширяет круг видимости).

## What Changes

- **Реестр инструментов (`tool-registry`):**
  - Добавить `context.save@1` и `context.share@1` в `PLATFORM_CONTEXT_TOOLS` (`src/modules/tools/platform-tools.ts`) со свойствами `queue = 'space'`, `riskClass = 'write'`, `systemOnly = false`, `autoAttach = 'client-facing'`, `managedByPlatform = true` и актуальными JSON Schema входа/выхода.
  - Расширить `CONTEXT_SEARCH_INPUT_SCHEMA` опциональным полем `contextIds` (`array` строк до 20 элементов) для поиска внутри выбранных именованных контекстов.
  - Добавить обратимую идемпотентную TypeORM-миграцию `SpaceContextStage3Tools` (`src/database/migrations/1797700000000-SpaceContextStage3Tools.ts`), сидирующую `context.save@1` и `context.share@1` и обновляющую схему `context.search@1`.
  - Сохранить защиту `managedByPlatform = true` от изменения `riskClass` (`403 platform_tool_immutable`), от блокировки в `tenant_policy.deniedTools` (`422 platform_tool_protected`) и исключение из ручного назначения на роли.
- **Авторизация запусков (`run-authorization`):**
  - Обновить `RunsService.compute` (`src/modules/runs/runs.service.ts`) так, чтобы автоподключаемые платформенные инструменты получали политику согласования по классу риска (`defaultApproval(risk)`: для `read` → `'never'`, для `write` → `'always'`), а для `context.share@1` безусловно фиксировалось `approval = 'always'`, которое не может быть ослаблено `AgentSpec` или политикой.
  - Сохранить изоляцию фоновых запусков (`clientFacing = false`) и системного агента `page-builder` (`isForbiddenPageBuilderTool` уже блокирует `context.*`).

### Отложено на следующие этапы

- **Этап 4:** регистрация `context.query@1` (очередь `docs`, `riskClass = 'read'`) для таблиц (DuckDB/datasets) и каталога БД `mcp-toolbox`.
- **Этап 5:** раздел `/contexts` в Cortex Admin Console, роли кураторов контекстов `department`/`company`, управление `Verified`/`expires_at`, правила `sensitivity` в `TenantPolicy` и карточка `llm.reranker_model`.
- **Отложено (Post-MVP — Аудио / видео ASR):** карточка `llm.stt_model` в `/settings/llm`.

## Capabilities

### New Capabilities

### Modified Capabilities
- `tool-registry`: Регистрация платформенных инструментов `context.save@1` и `context.share@1` (`riskClass = 'write'`, `autoAttach = 'client-facing'`, `managedByPlatform = true`) и добавление `contextIds` в JSON Schema `context.search@1` через обратимую миграцию БД.
- `run-authorization`: Назначение политики согласования по классу риска для автоподключаемых платформенных инструментов и принудительный `approval = 'always'` для `context.share@1` (и `context.save@1`) в токене полномочий без возможности ослабления из `AgentSpec`.

## Impact

- **`src/modules/tools/platform-tools.ts`:** новые `CONTEXT_SAVE_*_SCHEMA`, `CONTEXT_SHARE_*_SCHEMA`, расширение `CONTEXT_SEARCH_INPUT_SCHEMA` и `PLATFORM_CONTEXT_TOOLS` (с опорой на `@megabrain/contracts/cortex`).
- **`src/database/migrations/1797700000000-SpaceContextStage3Tools.ts`:** новая обратимая идемпотентная миграция `builtin_tool`.
- **`src/modules/runs/runs.service.ts`:** расчёт `approval` для `eligibleAutoAttach` (вместо захардкоженного `'never'`).
- **Тесты:** расширение `src/modules/tools/tools.service.spec.ts` и `src/modules/runs/runs.service.spec.ts`.
- **Смежные репозитории:** `megabrain-core` (контракт `PLATFORM_CONTEXT_TOOL_KEYS`, реализация инструментов, БД `mb_context` и defense-in-depth в `policy.ts`) и `megabrain-client` (`<ContextBar>`, вкладка «Контексты», `ShareContextDialog`).
