# Proposal: Контекст и векторный поиск — Этап 1 (`space-context-stage-1`)

## Why

В платформе megabrain2 внедряется система единого контекста и гибридного векторно-лексического поиска («Умный Space», Этап 1 концепта `docs/concept/megabrain-context-concept.md`): документы и переписка в Space и личных диалогах автоматически индексируются в `megabrain-core` (`pgvector`), а агенты получают платформенные инструменты `context.search@1`, `context.read@1`, `context.list@1` и фоновый ambient retrieval. Чтобы администратор клиента мог за 30 секунд подключить модель эмбеддингов (как через пресет известного внешнего провайдера — введя только токен, так и по адресу локального OpenAI-совместимого сервера в закрытом периметре), а runtime мог безопасно получать параметры эмбеддингов, автоподключаемые инструменты `context.*@1` и иерархию департаментов пользователя (`dept_ancestors`) в токене полномочий без нарушения двухконтурной приватности (Cortex не хранит файлы, чанки и векторы), требуются изменения в управляющем контуре `megabrain-cortex`.

## What Changes

- **Концепция (`docs/concept/megabrain-context-concept.md`):**
  - Сохраняется согласованная спецификация концепта `megabrain-context-concept.md` (v1.0), фиксирующая двухконтурную границу (Cortex — права/метаданные/настройки моделей; Core — контент и векторы `mb_context`).
- **Настройка модели эмбеддингов в `/settings/llm` (`embedding-model-settings`, `src/modules/llm/`, `src/modules/outbox/`, `@megabrain/contracts/cortex`):**
  - В `SystemSetting` добавляется системный параметр `llm.embedding_model` с тремя режимами конфигурации:
    1. **Внешний пресет (`preset`)** с автоподстановкой `baseUrl` и рекомендуемых моделей (достаточно ввести API-токен): `openai`, `voyage`, `cohere`, `jina`, `mistral`, `openrouter`;
    2. **Локальный / OpenAI-совместимый сервер (`local`)**: произвольный URL (`vLLM`, `HF TEI`, `Ollama`, `Armada` и т.п.) и имя модели, ключ опционален;
    3. **Существующее подключение LLM (`connection`)**: переиспользование `baseUrl` и `secretRef` из выбранной записи `llm_connection` без дублирования токена.
  - API-ключ эмбеддингов **никогда** не хранится в БД Cortex и не возвращается в консоль: пишется в OpenBao KV v2 по пути `megabrain/llm/embedding#apiKey` (в `SystemSetting` хранится только `secretRef`, в UI возвращается `hasKey: boolean`).
  - Добавляются админ-эндпоинты:
    - `GET /api/v1/admin/settings/llm/embedding` (`admin:settings:read`) — текущая конфигурация (`hasKey`, `generation`, `dimensions`, `presets[]`);
    - `PUT /api/v1/admin/settings/llm/embedding` (`admin:settings:edit`) — сохранение/отключение, автоинкремент `generation` при изменении `model`, `dimensions` или `baseUrl` (с изменением пространства векторов), транзакционная запись `audit_record` (`llm.embedding_model_set`) и публикация события `llm.embedding_model_changed` в `mb.cortex.events` через `outbox_event`;
    - `POST /api/v1/admin/settings/llm/embedding/probe` (`admin:settings:edit`) — тестовый вызов `POST {baseUrl}/embeddings` с мини-запросом (`"megabrain probe"`), проверяющий доступность, валидность ключа, поддержку `/embeddings`, латентность и **автоматически определяющий фактическую размерность вектора (`dimensions`)** из `data[0].embedding.length`.
  - Добавляется внутренний эндпоинт `GET /internal/v1/llm-connections/embedding` (`@Internal('internal:runtime')`) — отдаёт runtime конфигурацию модели эмбеддингов (`enabled`, `baseUrl`, `secretRef`, `model`, `dimensions`, `batchSize`, `generation`), строго без значения секрета.
- **Платформенные инструменты контекста (`tool-registry`, `src/modules/tools/platform-tools.ts`, миграция TypeORM):**
  - В `builtin_tool` регистрируются 3 платформенных инструмента (`queue = 'space'`, `riskClass = 'read'`, `systemOnly = false`, `autoAttach = 'client-facing'`, `managedByPlatform = true`, `release = 'platform:space-context@1'`):
    - `context.search@1` — гибридный векторно-лексический поиск по эффективному контексту запуска;
    - `context.read@1` — чтение фрагмента источника по якорю (`page`, `lineStart`, `heading` и др.);
    - `context.list@1` — оглавление доступных контекстов и источников.
  - На них распространяется существующая защита платформенных инструментов (`403 platform_tool_immutable` при смене `riskClass`, `422 platform_tool_protected` при попытке добавить в `deniedTools`, исключение из ручного каталога ролей).
- **Расширение токена полномочий и защита `page-builder` (`run-authorization`, `src/modules/runs/runs.service.ts`):**
  - Автоподключение `context.{search,read,list}@1` для всех несистемных `clientFacing` запусков (использует уже существующую логику `autoAttach = 'client-facing'`).
  - В `isForbiddenPageBuilderTool` добавляется явный запрет `key.startsWith('context.')` (защита изолированной песочницы `page-builder`).
  - В `CapabilityTokenClaims` добавляется опциональное поле `dept_ancestors?: number[]` (вычисляется из `User.department.ancestors` в `RunsService`), чтобы runtime мог с первого дня единообразно строить 4-уровневый каскад контекста без дополнительных походов в Cortex.
- **Админ-консоль (`admin-console`, `admin/components/sections/llm-settings.tsx`):**
  - В разделе `/settings/llm` (рядом с `<EngineSettings />` и `<HarnessModel />`) добавляется карточка **`<EmbeddingSettings />`**: переключатель «Включить векторный поиск», выбор режима (пресет / локальный адрес / существующее подключение), поле API-ключа (только запись, индикатор «ключ задан»), кнопка «Проверить» с отображением определённой размерности и времени ответа, а также обязательный диалог подтверждения `<Confirm>` при смене активной модели/размерности (предупреждение о фоновой переиндексации).

### Что отложено на следующие этапы (Этап 2+)

- **Этап 2:** настройка VLM/OCR-модели кэширования изображений и сканов (`llm.vision_model`) и фоновых выжимок тредов.
- **Этап 3:** метаданные и аудит именованных контекстов и межчатового шаринга (`context.save@1`, `context.share@1` с `approval: always`).
- **Этап 4:** платформенный инструмент `context.query@1` (гибрид DuckDB для XLSX/CSV + PG Datasets) и интроспекция каталога БД `mcp-toolbox`.
- **Этап 5:** отдельный раздел админ-консоли `/contexts` для курации контекстов Департаментов и Компании, роль куратора знаний, метки `Verified` / `expires_at`, правила `sensitivity` в `TenantPolicy`, карточка `llm.reranker_model`.
- **Отложено (Post-MVP):** аудио / ASR (`llm.stt_model`, расширение `RoleEntity.uploadFileTypes` на аудиоформаты).

## Capabilities

### New Capabilities
- `embedding-model-settings`: настройка системной модели эмбеддингов в `/settings/llm` (`llm.embedding_model`) с внешними пресетами, локальным OpenAI-совместимым адресом и переиспользованием `LlmConnection`, хранением секрета в OpenBao, проверкой (`probe`) с автоопределением размерности вектора, версионированием `generation`, событием `llm.embedding_model_changed` и внутренним API для runtime.

### Modified Capabilities
- `tool-registry`: регистрация платформенных инструментов `context.search@1`, `context.read@1`, `context.list@1` (`queue = 'space'`, `riskClass = 'read'`, `autoAttach = 'client-facing'`, `managedByPlatform = true`) и их защита от мутации риска и включения в `deniedTools`.
- `run-authorization`: добавление `dept_ancestors` в `CapabilityTokenClaims`, автоподключение `context.*@1` для `clientFacing` запусков и запрет `context.*` в `isForbiddenPageBuilderTool`.
- `admin-console`: карточка настройки модели эмбеддингов `<EmbeddingSettings />` в разделе `/settings/llm` с пресетами, проверкой размерности и подтверждением при смене модели.

## Impact

- **Контракты (`@megabrain/contracts/cortex`):** новые схемы `EmbeddingModelConfig`, `EmbeddingPreset`, `InternalEmbeddingConfig`, событие `llm.embedding_model_changed` в `CortexEvent`, опциональное поле `dept_ancestors` в `CapabilityTokenClaims`, константы `PLATFORM_CONTEXT_TOOL_KEYS`.
- **Бэкенд Cortex (`megabrain-cortex/src/`):** `src/modules/llm/` (`llm.service.ts`, `llm.controller.ts`, `llm.module.ts` — инъекция `OutboxService`), `src/modules/tools/platform-tools.ts`, новая миграция `src/database/migrations/*-SpaceContextTools.ts`, `src/modules/runs/runs.service.ts`.
- **Админ-консоль (`megabrain-cortex/admin/`):** `admin/components/sections/llm-settings.tsx`, словари локализации админ-консоли.
- **Смежные репозитории:** `megabrain-core` (change `space-context-stage-1`) потребляет `GET /internal/v1/llm-connections/embedding`, событие `llm.embedding_model_changed`, `dept_ancestors` и реализует `context.{search,read,list}@1`; `megabrain-client` (change `space-context-stage-1`) отображает цитаты и 60%-превью.
