# Tasks: Контекст и векторный поиск — Этап 1 (`megabrain-cortex`)

## 1. Документация и контракты

- [x] 1.1 Сохранить согласованный концепт `docs/concept/megabrain-context-concept.md` (v1.0) и обновить ссылку на пакет `@megabrain/contracts` (после добавления схем `InternalEmbeddingConfig`, `llm.embedding_model_changed`, `dept_ancestors`, `PLATFORM_CONTEXT_TOOL_KEYS` в `megabrain-core/packages/contracts`); проверка: файл существует и `npm run build` в `megabrain-cortex` проходит без ошибок типов.

## 2. Настройка модели эмбеддингов (`embedding-model-settings`)

- [x] 2.1 Реализовать в `src/modules/llm/llm.service.ts` и `src/modules/llm/llm.module.ts` справочник `EMBEDDING_PRESETS` (`openai`, `voyage`, `cohere`, `jina`, `mistral`, `openrouter`), чтение/сохранение `SystemSetting` (`llm.embedding_model`) в режимах `preset`/`local`/`connection`, запись/удаление ключа в Vault (`megabrain/llm/embedding#apiKey`), версионирование `generation`, запись `audit_record` (`llm.embedding_model_set`) и транзакционную публикацию `llm.embedding_model_changed` в `OutboxService` (включая отключение при закрытии привязанного `LlmConnection`); проверка: модульные тесты `llm-embedding.spec.ts` покрывают все сценарии режимов, изоляции секрета и инкремента `generation`.
- [x] 2.2 Реализовать `LlmService.probeEmbedding()` (`POST {baseUrl}/embeddings` с `"megabrain probe"`, таймаут 10 с, лимит тела 512 KiB, поддержка сохранённого ключа из Vault и `connection`, автоопределение `dimensions` в диапазоне `64..4000`, нормализация ошибок `unauthorized`/`unreachable`/`timeout`/`unsupported_dimensions`); проверка: модульные тесты `llm-embedding.spec.ts` с локальным HTTP-стабом проверяют успешный `probe` (1024/1536/3072), ошибки и отсутствие утечки секретов.
- [x] 2.3 Добавить эндпоинты в `src/modules/llm/llm.controller.ts`: `GET/PUT /api/v1/admin/settings/llm/embedding`, `POST /api/v1/admin/settings/llm/embedding/probe` (права `admin:settings:read` / `admin:settings:edit`) и `GET /internal/v1/llm-connections/embedding` (`@Internal('internal:runtime')`); проверка: модульные тесты контроллера подтверждают проверку прав, форму ответа (`hasKey`, без ключа) и разрешение `connection`.
- [x] 2.4 Написать интеграционные тесты API (`test/embedding-settings.e2e-spec.ts` или `src/modules/llm/llm-embedding.int.spec.ts`) поверх PostgreSQL и HTTP-стаба на полный цикл `GET → probe → PUT (generation 1) → PUT (смена модели, generation 2) → GET /internal/v1/llm-connections/embedding`, аудит и outbox; проверка: `npm test -- llm-embedding` проходит на 100%.

## 3. Платформенные инструменты контекста (`tool-registry`)

- [x] 3.1 Добавить `PLATFORM_CONTEXT_TOOLS` (`context.search@1`, `context.read@1`, `context.list@1`, `queue = 'space'`, `riskClass = 'read'`, `systemOnly = false`, `autoAttach = 'client-facing'`, `managedByPlatform = true`) с JSON Schema в `src/modules/tools/platform-tools.ts` и расширить защиту платформенных инструментов (`403 platform_tool_immutable`, `422 platform_tool_protected` для `context.*`, исключение из `/api/v1/admin/permission-catalog`); проверка: `npm run build` и unit-тесты `tools`/`policy` проходят.
- [x] 3.2 Создать обратимую идемпотентную миграцию `src/database/migrations/1797400000000-SpaceContextTools.ts` (`INSERT ... ON CONFLICT ("name", "version") DO UPDATE` и `down`); проверка: миграция применяется дважды подряд без ошибок, откатывается и накатывается повторно.
- [x] 3.3 Написать unit и интеграционные тесты для `context.{search,read,list}@1` (идемпотентный `POST /internal/v1/tools`, `409` на смене очереди, `403` на смене риска, `422` в `deniedTools`, отсутствие в `permission-catalog`); проверка: `npm test -- tools` и `npm test -- policy` проходят полностью.

## 4. Авторизация запусков и `dept_ancestors` (`run-authorization`)

- [x] 4.1 Добавить запрет `key.startsWith('context.')` в `isForbiddenPageBuilderTool` (`src/modules/runs/runs.service.ts`) и подтвердить автоподключение `context.{search,read,list}@1` для `resolveClientFacing === true` (и отсутствие для `clientFacing = false` и `page-builder`); проверка: `npm test -- runs.service` проходит.
- [x] 4.2 Передавать опциональное поле `dept_ancestors?: number[]` (из `User.department.ancestors`) в `CapabilityTokenClaims` при выпуске, продлении и обновлении версии запуска (`authorize`, `renew`, `upgrade`); проверка: декодированный JWT в unit-тесте содержит `dept_ancestors` для пользователя с отделом и опускает поле для пользователя без отдела.
- [x] 4.3 Дополнить интеграционные тесты `runs` сценариями автоподключения `context.*@1`, изоляции `page-builder` и `dept_ancestors`; проверка: `npm test -- runs` проходит полностью.

## 5. Карточка «Модель эмбеддингов» в админ-консоли (`admin-console`)

- [x] 5.1 Реализовать компонент `<EmbeddingSettings />` в `admin/components/sections/llm-settings.tsx` (переключатель включения, режимы `preset`/`local`/`connection`, поле токена write-only с бейджем `hasKey`, кнопка «Проверить» с выводом размерности и латентности, диалог `<Confirm>` при смене активной модели/размерности, read-only режим без `admin:settings:edit`) и добавить все ключи локализации; проверка: `cd admin && npm run build` проходит без ошибок.
- [x] 5.2 Добавить Vitest unit-тесты для `<EmbeddingSettings />` (быстрый пресет, локальный URL без ключа, read-only, показ `<Confirm>` при смене модели); проверка: `cd admin && npm test` проходит полностью.
- [x] 5.3 Добавить Playwright E2E-сценарий для `/settings/llm` (`<EmbeddingSettings />`: пресет + probe + сохранение + `<Confirm>` при смене модели); проверка: `cd admin && npm run test:e2e -- llm` проходит.

## 6. Сквозная проверка

- [x] 6.1 Прогнать полный набор проверок в `megabrain-cortex` и `megabrain-cortex/admin` (`npm run lint`, `npm run build`, `npm test`, `cd admin && npm run build && npm test`) и убедиться в отсутствии регрессий и утечек секретов; проверка: все команды завершаются с кодом 0.

## Workflow follow-up

- Согласовать и заархивировать change после завершения реализации и прохождения приёмочных проверок.
