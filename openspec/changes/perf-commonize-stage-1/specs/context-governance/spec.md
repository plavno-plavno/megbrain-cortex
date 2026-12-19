# Spec Delta

## ADDED Requirements

### Requirement: Выравнивание IndexStatus и границ конфигов эмбеддингов и реранкера с контрактами
Cortex и Admin Console SHALL использовать канонические значения `IndexStatus` (`queued | indexing | ready | failed | deleted`) и границы `RerankerConfig.topN` (`1..50`) и `EmbeddingConfig.batchSize` (`1..512`, по умолчанию `64`), совпадающие с `@megabrain/contracts`, без хранения текстов документов (концепт контекстов 8.1, 12; аудит 2.1).

#### Scenario: Отображение канонических статусов индексации в разделе `/contexts`
- **WHEN** metadata-only API возвращает источники со статусами `"indexing"` и `"failed"`
- **THEN** таблица источников в `admin/components/sections/contexts.tsx` корректно распознаёт и отображает локализованные бейджи для `"indexing"` и `"failed"` вместо устаревших `"processing"` и `"error"`, не запрашивая и не отображая текст документов

#### Scenario: Валидация границ topN реранкера и batchSize эмбеддингов по `@megabrain/contracts`
- **WHEN** администратор отправляет `PUT /api/v1/admin/settings/llm/reranker` с `topN = 51` либо `PUT /api/v1/admin/settings/llm/embedding` с `batchSize = 512` или без `batchSize`
- **THEN** `topN = 51` отклоняется с ошибкой валидации (допустимо `1..50`), `batchSize = 512` принимается, а при отсутствии `batchSize` применяется значение по умолчанию `64`
