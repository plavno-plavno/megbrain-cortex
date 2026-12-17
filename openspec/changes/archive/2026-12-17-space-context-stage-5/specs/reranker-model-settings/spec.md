# Spec Delta: reranker-model-settings

## Purpose

Определяет настройку опциональной модели реранкера (`llm.reranker_model`) в Cortex `/settings/llm`: пресеты (Cohere, Jina, Voyage), локальный URL, переиспользование `LlmConnection`, хранение API-ключа только в OpenBao (`megabrain/llm/reranker#apiKey`), тестовый Probe, внутренний API для runtime и событие `llm.reranker_model_changed` (концепт контекстов 5.4, 8.1, 12).

## ADDED Requirements

### Requirement: Хранение `llm.reranker_model` в `system_setting` и секрета только в OpenBao
Система SHALL хранить настройки модели реранкера в `system_setting` под ключом `llm.reranker_model` (`enabled`, `mode: 'preset' | 'local' | 'connection'`, `preset`, `connectionId`, `baseUrl`, `secretRef`, `model`, `topN`, `checkedAt`). API-ключ MUST записываться только в OpenBao по пути `megabrain/llm/reranker` (`secretRef = 'megabrain/llm/reranker#apiKey'`) и MUST NOT храниться в БД или возвращаться в админ-API (концепт контекстов 8.1).

#### Scenario: Сохранение пресета Cohere или Jina только по API-ключу
- **WHEN** администратор вызывает `PUT /api/v1/admin/settings/llm/reranker` с `{ enabled: true, mode: "preset", preset: "cohere", model: "rerank-v3.5", apiKey: "sk-test" }`
- **THEN** ключ сохраняется в OpenBao по пути `megabrain/llm/reranker`, в `system_setting` пишется `secretRef: "megabrain/llm/reranker#apiKey"`, в `audit_record` пишется `llm.reranker_model_set`, а в `mb.cortex.events` публикуется `llm.reranker_model_changed`
- **AND** `GET /api/v1/admin/settings/llm/reranker` возвращает `hasKey: true` и не содержит значения ключа

#### Scenario: Подключение локального реранкера без API-ключа
- **WHEN** администратор сохраняет `{ enabled: true, mode: "local", baseUrl: "http://tei-rerank:8080/rerank", model: "BAAI/bge-reranker-v2-m3" }` без ключа
- **THEN** настройка сохраняется с `secretRef: null` и `hasKey: false`

### Requirement: Проверка подключения реранкера (Probe), внутренний API и карточка `<RerankerSettings />`
Cortex SHALL предоставлять `POST /api/v1/admin/settings/llm/reranker/probe` (таймаут 10 с, `redirect: 'manual'`, проверка реального ранжирования 2 тестовых документов, безопасные коды ошибок), внутренний `GET /internal/v1/llm-connections/reranker` (`@Internal('internal:runtime')`) и карточку `<RerankerSettings />` в `/settings/llm` (концепт контекстов 8.1, 12).

#### Scenario: Успешный Probe и чтение конфигурации runtime
- **WHEN** администратор нажимает «Проверить» в `<RerankerSettings />`, а затем воркер `megabrain-core` вызывает `GET /internal/v1/llm-connections/reranker`
- **THEN** Probe подтверждает доступность и возвращает латентность в мс, а внутренний эндпоинт возвращает `{ enabled, baseUrl, secretRef, model, topN }` без значения ключа
- **AND** при отключённом реранкере (`enabled: false`) поиск продолжает работать на RRF без ошибок
