# Spec Delta: connection-registry

## ADDED Requirements

### Requirement: Служебный список метаданных БД для интроспекции каталога и событие `connection.catalog_changed`
Cortex SHALL предоставлять внутренний эндпоинт `GET /internal/v1/connections/databases` (`@Internal('internal:runtime')`), возвращающий метаданные активных подключений БД (`id`, `connectionId`, `title`, `engine`, `tablesTool`, `sqlTool`, `spaceIds`) без паролей и секретов, и публиковать событие `connection.catalog_changed` в outbox `mb.cortex.events` при создании, обновлении, обновлении инструментов, удалении БД или изменении её привязки к Space (концепт контекстов 4, 8, 12).

#### Scenario: Runtime запрашивает список подключений БД для интроспекции каталога
- **WHEN** воркер `megabrain-core` с техническим токеном `internal:runtime` вызывает `GET /internal/v1/connections/databases`
- **THEN** Cortex возвращает массив открытых БД-подключений (`kind = 'database'`, `status = 'open'`) с именами инструментов `{id}_tables`/`{id}_sql` и списком привязанных `spaceIds`
- **AND** ответ не содержит паролей, значений секретов и закрытых/не-БД подключений

#### Scenario: Публикация `connection.catalog_changed` при жизненном цикле БД-подключения
- **WHEN** администратор создаёт, обновляет инструменты или удаляет БД-подключение `erp` (либо добавляет/удаляет `erp` в ростере Space)
- **THEN** в той же транзакции в `outbox_event` записывается событие `connection.catalog_changed` с `{ connectionId: "mcp:erp", kind: "database", action }` без секретов и содержимого таблиц БД
