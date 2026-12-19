# Spec Delta

## Purpose

Определяет надёжность и пропускную способность слоя PostgreSQL в `megabrain-cortex`: корректный разбор и передачу параметров пула соединений в TypeORM/pg, индексирование горячих таблиц и ограниченную фоновую очистку бесконтрольно растущих журналов `outbox_event` и `quota_usage_entry` (концепт cortex 10.4, 11; аудит 1.2).

## ADDED Requirements

### Requirement: Корректный разбор DATABASE_MAX_CONNECTIONS и передача extra.max в TypeORM
Конфигурация БД Cortex SHALL разбирать `DATABASE_MAX_CONNECTIONS` в десятичной системе (`radix = 10`, по умолчанию `100`) и передавать `extra.max`, `extra.idleTimeoutMillis` и `extra.connectionTimeoutMillis` в пул `pg` через `TypeOrmConfigService` (концепт cortex 10.4; аудит 1.2).

#### Scenario: Разбор десятичного значения DATABASE_MAX_CONNECTIONS
- **WHEN** переменная окружения `DATABASE_MAX_CONNECTIONS` установлена в `"40"`
- **THEN** `databaseConfig()` возвращает `maxConnections = 40` (а не `80` из-за ошибочного основания `20`)
- **AND** `TypeOrmConfigService.createTypeOrmOptions()` передаёт `extra.max = 40`, `extra.idleTimeoutMillis` и `extra.connectionTimeoutMillis` в конфигурацию драйвера

#### Scenario: Значения по умолчанию при отсутствии переменной окружения
- **WHEN** `DATABASE_MAX_CONNECTIONS` не задана в окружении
- **THEN** `databaseConfig()` использует `maxConnections = 100`, а `TypeOrmConfigService` передаёт положительные значения `extra.max`, `extra.idleTimeoutMillis` и `extra.connectionTimeoutMillis` вместе с настроенным `extra.ssl`

### Requirement: Индексы горячих таблиц Cortex и очистка outbox_event и quota_usage_entry
Схема БД Cortex SHALL содержать 7 целевых индексов горячих таблиц (`audit_record`, `agent_run`, `agent_run_event`, `agent_watch`, `usage_daily`, `run_permission_set`, частичный индекс `outbox_event`), а фоновая очистка MUST ограниченными батчами удалять устаревшие опубликованные `outbox_event` и `quota_usage_entry` (концепт cortex 10.4, 11; аудит 1.2).

#### Scenario: Обратимая идемпотентная миграция 7 индексов горячих таблиц
- **WHEN** выполняется миграция `1798000000000-PerformanceIndexes.ts` (`up`), затем её откат (`down`) и повторный прогон (`up`)
- **THEN** в PostgreSQL создаются индексы для `audit_record (at DESC, id DESC)` (и фильтров `action`/`actor`), `agent_run (tenant, COALESCE(started_at, updated_at) DESC)`, `agent_run_event (run_id, type)`, `agent_watch (tenant, user_ref)`, `usage_daily (tenant, user_ref, day DESC)`, `run_permission_set ("runId", id DESC)` и частичный индекс `outbox_event ("createdAt", id) WHERE "publishedAt" IS NULL`
- **AND** `down` чисто удаляет добавленные индексы без потери данных таблиц

#### Scenario: Ограниченная очистка опубликованных outbox_event и старых quota_usage_entry
- **WHEN** запускается задача очистки при наличии опубликованных `outbox_event` старше окна хранения, неопубликованных `outbox_event` и записей `quota_usage_entry` старше окна хранения
- **THEN** удаляется не более заданного лимита строк за один батч только среди опубликованных `outbox_event` (`"publishedAt" IS NOT NULL`) и истёкших `quota_usage_entry`
- **AND** неопубликованные события `outbox_event` и свежие записи идемпотентности `quota_usage_entry` не затрагиваются
