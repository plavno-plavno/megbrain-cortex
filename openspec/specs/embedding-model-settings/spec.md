# embedding-model-settings Specification

## Purpose

Определяет администрирование параметра модели эмбеддингов `llm.embedding_model` в Cortex (пресеты, локальный URL или `llm_connection`), изоляцию секретов в Vault, live-проверку подключения с автоопределением размерности (`probe`), монотонный номер поколения `generation`, аудит, outbox-событие `llm.embedding_model_changed` и внутренний API для runtime (концепт контекстов 8).

## Requirements

### Requirement: Режимы настройки модели эмбеддингов
Система SHALL хранить в `SystemSetting` (`llm.embedding_model`) настройку модели эмбеддингов с флагом `enabled` и тремя режимами источника: `preset` (`openai`, `voyage`, `cohere`, `jina`, `mistral`, `openrouter` с автоподстановкой `baseUrl`), `local` (произвольный OpenAI-совместимый URL, ключ опционален) и `connection` (ссылка на открытое `llm_connection`) (концепт контекстов 8.1).

#### Scenario: Настройка внешнего пресета только по токену
- **WHEN** администратор с правом `admin:settings:edit` сохраняет `llm.embedding_model` с `mode = "preset"`, `preset = "openai"`, `model = "text-embedding-3-small"` и API-ключом
- **THEN** система автоматически фиксирует `baseUrl = "https://api.openai.com/v1"`, сохраняет ключ в Vault и возвращает конфигурацию с `hasKey: true`

#### Scenario: Настройка локального сервера без API-ключа
- **WHEN** администратор сохраняет `mode = "local"`, `baseUrl = "http://tei.internal:8080/v1"`, `model = "BAAI/bge-m3"` без API-ключа
- **THEN** система сохраняет конфигурацию с `secretRef = null` и `hasKey = false`

#### Scenario: Переиспользование существующего подключения LLM
- **WHEN** администратор сохраняет `mode = "connection"` с идентификатором открытого подключения `llm_connection` и именем модели
- **THEN** система валидирует существование и открытый статус подключения, не требует ввода отдельного ключа и отдаёт runtime `baseUrl` и `secretRef` этого подключения

#### Scenario: Некорректная или закрытая ссылка на подключение
- **WHEN** администратор передаёт `mode = "connection"` с несуществующим или закрытым `connectionId`
- **THEN** система отклоняет запрос с ошибкой `422`

### Requirement: Изоляция секрета модели эмбеддингов
API-ключ модели эмбеддингов MUST NOT храниться в БД Cortex и MUST NOT возвращаться ни через админ-API, ни через внутренний API. В режиме `preset` и `local` (при наличии ключа) ключ SHALL записываться в Vault по пути `megabrain/llm/embedding` (поле `apiKey`), а в БД хранится только ссылка `secretRef = "megabrain/llm/embedding#apiKey"` (концепт контекстов 8.1, концепт cortex 8).

#### Scenario: Обновление параметров без повторного ввода ключа
- **WHEN** администратор изменяет `batchSize` или `model` в уже сохранённой настройке, не передавая `apiKey`
- **THEN** существующий секрет в Vault и `secretRef` сохраняются без изменений

#### Scenario: Удаление сохранённого ключа
- **WHEN** администратор передаёт `apiKey: ""` для локального подключения
- **THEN** система удаляет секрет из Vault и устанавливает `secretRef = null`

#### Scenario: Просмотр настройки через API
- **WHEN** администратор запрашивает `GET /api/v1/admin/settings/llm/embedding`
- **THEN** ответ содержит признак `hasKey`, но не содержит значения ключа и не раскрывает содержимое Vault

### Requirement: Проверка подключения эмбеддингов и автоопределение размерности (Probe)
Система SHALL предоставлять админ-операцию `POST /api/v1/admin/settings/llm/embedding/probe` (`admin:settings:edit`), выполняющую реальный запрос `POST {baseUrl}/embeddings` с короткой проверочной строкой и возвращающую `{ ok, dimensions, latencyMs, error? }` (концепт контекстов 8.1, 8.2).

#### Scenario: Успешная проверка с автоопределением размерности
- **WHEN** администратор запускает проверку для доступного OpenAI-совместимого сервера эмбеддингов
- **THEN** система выполняет запрос `/embeddings`, считывает фактическую длину вектора `data[0].embedding.length` и возвращает `ok: true`, точную размерность `dimensions` (в диапазоне `64..4000`) и `latencyMs`

#### Scenario: Проверка с уже сохранённым в Vault ключом
- **WHEN** администратор вызывает `probe` без передачи нового `apiKey` при наличии сохранённого секрета в Vault (или в режиме `connection`)
- **THEN** система использует сохранённый в Vault ключ для тестового вызова

#### Scenario: Сервер отклонил ключ или модель не поддерживает эмбеддинги
- **WHEN** провайдер отвечает `401`/`403`, ошибкой неподдерживаемой модели или таймаутом 10 секунд
- **THEN** система возвращает `{ ok: false, error }` с нормализованным кодом ошибки (`unauthorized`, `unreachable`, `timeout`, `invalid_response`, `http_<code>`) без раскрытия секретов

#### Scenario: Неподдерживаемая размерность для `halfvec` HNSW
- **WHEN** провайдер возвращает вектор длиной менее 64 или более 4000 измерений
- **THEN** проверка возвращает `ok: false` с ошибкой `unsupported_dimensions`

### Requirement: Поколение модели (`generation`), аудит и уведомление runtime
При изменении активного векторного пространства (`model`, `dimensions` или `baseUrl` при включённой настройке) система SHALL атомарно инкрементировать монотонный номер поколения `generation`, записывать событие в `audit_record` (`action = "llm.embedding_model_set"`) и публиковать транзакционное outbox-событие `llm.embedding_model_changed` в `mb.cortex.events` (концепт контекстов 8.2, концепт cortex 11).

#### Scenario: Первичное включение модели эмбеддингов
- **WHEN** администратор впервые включает `llm.embedding_model` с `dimensions = 1536`
- **THEN** система сохраняет `generation = 1`, создаёт запись аудита и публикует `llm.embedding_model_changed` с `generation = 1`, `model`, `dimensions` и `enabled = true`

#### Scenario: Смена модели на другую размерность
- **WHEN** администратор меняет активную модель с `BAAI/bge-m3` (`1024`, `generation = 1`) на `text-embedding-3-small` (`1536`)
- **THEN** система инкрементирует `generation` до `2`, записывает аудит с прежней и новой моделью и публикует `llm.embedding_model_changed` (`generation = 2`)

#### Scenario: Изменение не меняющее векторное пространство
- **WHEN** администратор изменяет только `batchSize` или обновляет API-ключ без смены `model`, `dimensions` и `baseUrl`
- **THEN** `generation` остаётся прежним, запись аудита создаётся, а `llm.embedding_model_changed` уведомляет runtime об обновлении конфигурации без переиндексации

### Requirement: Внутренний API конфигурации эмбеддингов для runtime
Система SHALL предоставлять эндпоинт `GET /internal/v1/llm-connections/embedding` (доступный только технической учётке `internal:runtime`), возвращающий актуальную конфигурацию `{ enabled, baseUrl, secretRef, model, dimensions, batchSize, generation }` без значения API-ключа (концепт контекстов 8.2).

#### Scenario: Настройка не задана
- **WHEN** runtime запрашивает `GET /internal/v1/llm-connections/embedding`, а параметр ещё не настроен
- **THEN** система возвращает `{ enabled: false, generation: 0 }`

#### Scenario: Активная настройка в режиме `connection`
- **WHEN** runtime запрашивает `GET /internal/v1/llm-connections/embedding` при `mode = "connection"`
- **THEN** система разрешает `baseUrl` и `secretRef` из привязанного `llm_connection` и возвращает их в плоской структуре; если связанное подключение закрыто, возвращает `enabled: false`
