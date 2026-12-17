# Design: Контекст и векторный поиск — Этап 1 (`megabrain-cortex`)

## Context

См. `proposal.md` (Why / What Changes). В `megabrain-cortex` уже реализованы:
- системные карточки настроек в `/settings/llm` (`SystemSetting`: `llm.harness_engines`, `llm.harness_model`) в `src/modules/llm/` и `admin/components/sections/llm-settings.tsx`;
- хранение API-ключей LLM в OpenBao KV v2 через `VaultKv` (`megabrain/llm/{id}#apiKey`);
- обобщённый механизм платформенных инструментов с `managedByPlatform = true` и `autoAttach = 'client-facing'` (`src/modules/tools/platform-tools.ts`, `RunsService.compute()`);
- дерево подразделений `Department.ancestors[]` и транзакционный `OutboxService` → `mb.cortex.events`.

Cortex придерживается строгой двухконтурной приватности: файлы, чанки, индексы и векторы живут исключительно в `megabrain-core` (`@megabrain/space`).

## Goals / Non-Goals

**Goals:**
- Дать администратору простой, безопасный и единообразный способ подключить любую OpenAI-совместимую модель эмбеддингов (пресеты внешних провайдеров только по токену, локальный сервер, либо переиспользование существующего `LlmConnection`).
- Гарантировать отсутствие ошибок несовпадения размерности (`dimensions`) за счёт живого `probe` до сохранения и версионирования `generation` для blue/green переиндексации в `megabrain-core`.
- Подключить платформенные `context.{search,read,list}@1` и передать `dept_ancestors` в `CapabilityTokenClaims` без ломки существующих контрактов.

**Non-Goals:**
- Хранение документов, чанков, векторов или метаданных файлов Space в БД Cortex.
- Раздел `/contexts` админ-консоли и роли куратора знаний (Этап 5).
- Карточки `llm.stt_model` (отложено — аудио) и `llm.reranker_model` (Этап 5).

## Decisions

### 1. Хранение `llm.embedding_model` в `SystemSetting` (а не в таблице `llm_connection`)
- **Решение:** использовать `SystemSetting` (ключ `'llm.embedding_model'`) по образцу `llm.harness_model` и `llm.harness_engines`, а API-ключ хранить в OpenBao по пути `megabrain/llm/embedding` (поле `apiKey`, `secretRef = "megabrain/llm/embedding#apiKey"`).
- **Альтернатива:** добавить колонку `capabilities` в `llm_connection` и заставлять админа сначала заводить отдельное LLM-подключение, а затем выбирать его в слоте эмбеддингов.
- **Почему так лучше:** администратор, который использует DeepSeek/Armada для чата и хочет подключить OpenAI/Voyage/TEI только для эмбеддингов (или просто вставить токен в пресет), настраивает это в одной карточке за 1 шаг, при этом режим `mode = "connection"` по-прежнему позволяет переиспользовать уже заведённое `LlmConnection` без дублирования ключей.

### 2. Единый OpenAI-совместимый протокол `POST {baseUrl}/embeddings` для всех пресетов
- **Решение:** встроенный справочник `EMBEDDING_PRESETS` (`openai`, `voyage`, `cohere` через `https://api.cohere.ai/compatibility/v1`, `jina`, `mistral`, `openrouter`) + `local` + `connection`. Все используют стандартный `POST {baseUrl}/embeddings` (`Authorization: Bearer ...`, `{ model, input, dimensions? }` → `{ data: [{ embedding: number[] }] }`).
- **Альтернатива:** подключать отдельные SDK для Cohere/Voyage/Jina.
- **Почему так лучше:** нулевые новые зависимости в Cortex и единый простой клиент эмбеддингов в `megabrain-core`; для `cohere` используется официальный OpenAI-совместимый эндпоинт `/compatibility/v1`.

### 3. Автоопределение `dimensions` через Probe и лимит `64..4000`
- **Решение:** `POST /api/v1/admin/settings/llm/embedding/probe` выполняет короткий запрос `{ model, input: "megabrain probe" }` (с таймаутом 10 с, опциональным `dimensions` для Matryoshka-моделей) и возвращает `data[0].embedding.length`. При сохранении `enabled = true` валидное `dimensions` в диапазоне `64..4000` обязательно (если админ не запускал Probe вручную и не указал `dimensions`, бэкенд может подставить дефолт из пресета либо потребовать `probe` для `local`/`connection`).
- **Почему `<= 4000`:** в `pgvector 0.8+` индекс HNSW поверх `halfvec` поддерживает до 4000 измерений (покрывает все популярные модели, включая `text-embedding-3-large` 3072 dim).

### 4. Поколение (`generation`) и событие `llm.embedding_model_changed`
- **Решение:** `LlmService.setEmbeddingModel` сравнивает прежнюю и новую тройку `(model, dimensions, baseUrl)` при `enabled = true`. Если векторное пространство изменилось (или настройка включается впервые с `generation = 0`), `generation` инкрементируется на 1; смена только `batchSize` или ротация `apiKey` поколение не меняет. В одной транзакции пишутся `SystemSetting`, `audit_record` (`llm.embedding_model_set`) и `outbox_event` (`type: 'llm.embedding_model_changed'`, payload: `{ tenant, enabled, model, dimensions, generation }`).
- **Зачем:** `megabrain-core` использует `generation` для blue/green переиндексации без простоя (новый частичный HNSW-индекс `WHERE embed_generation = N+1` строится параллельно с работой `N`).

### 5. Платформенные инструменты `context.{search,read,list}@1` и `dept_ancestors`
- **Решение:**
  - Добавить `PLATFORM_CONTEXT_TOOLS` в `src/modules/tools/platform-tools.ts` (`queue = 'space'`, `riskClass = 'read'`, `autoAttach = 'client-facing'`, `managedByPlatform = true`) и миграцию `1797400000000-SpaceContextTools.ts` (`INSERT ... ON CONFLICT DO UPDATE`).
  - Расширить `isProtectedPlatformTool` / `isPlatformToolKey` (если проверяется по списку) на `context.*`, а в `isForbiddenPageBuilderTool` (`src/modules/runs/runs.service.ts`) добавить `key.startsWith('context.')`.
  - В `RunsService.compute` / `signToken` загрузить `user.department?.ancestors` (один лёгкий `LEFT JOIN` к уже загружаемому `User`) и положить `dept_ancestors?: number[]` в `CapabilityTokenClaims`.

### 6. Интеграция контрактов (`@megabrain/contracts/cortex`)
- Все новые Zod-схемы (`EmbeddingPresetId`, `EmbeddingModelMode`, `InternalEmbeddingConfig`, `CortexEvent` вариант `llm.embedding_model_changed`, `CapabilityTokenClaims.dept_ancestors`, `PLATFORM_CONTEXT_TOOL_KEYS`) сначала добавляются в `megabrain-core/packages/contracts/src/cortex.ts` и потребляются в `megabrain-cortex` через `@megabrain/contracts/cortex` (согласно существующему контракту монорепо).

## Risks / Trade-offs

- **[Risk] SSRF через произвольный `baseUrl` в `probe` (режим `local`)** → Mitigation: эндпоинт защищён правом `admin:settings:edit` (доверенный администратор установки); таймаут 10 с, строгий парсинг JSON, лимит размера ответа 512 KiB, запрет редиректов со сбросом заголовка `Authorization`, нормализованные ошибки без утечки тела ответа при 4xx/5xx.
- **[Risk] Закрытие `LlmConnection`, на которое ссылается `llm.embedding_model` (`mode = "connection"`)** → Mitigation: `GET /internal/v1/llm-connections/embedding` проверяет `connection.status === 'open'`; при закрытии или удалении привязанного подключения `LlmService` публикует `llm.embedding_model_changed` с `enabled: false`, а в UI карточки показывается предупреждение.
- **[Risk] Совместимость с активным change `token-quotas`** → Mitigation: изменения локализованы в `src/modules/llm/`, `platform-tools.ts`, `runs.service.ts` (`dept_ancestors` и `isForbiddenPageBuilderTool`) без модификации сущностей квот токенов.

## Migration Plan

1. Обновить `@megabrain/contracts/cortex` (совместимое аддитивное расширение: все новые поля опциональны).
2. Применить миграцию `1797400000000-SpaceContextTools.ts` в `megabrain-cortex` (идемпотентный upsert 3 строк в `builtin_tool`, `down` удаляет эти 3 записи по `release = 'platform:space-context@1'`).
3. Развернуть обновлённый `megabrain-cortex` + `admin` UI. По умолчанию `llm.embedding_model` имеет `enabled: false`, поэтому существующие установки не меняют поведение до настройки администратором.
