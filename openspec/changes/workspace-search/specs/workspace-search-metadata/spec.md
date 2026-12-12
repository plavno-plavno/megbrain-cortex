# Spec Delta

## Purpose

Расширение внутреннего эндпоинта списка Spaces пользователя в Cortex (`GET /internal/v1/users/:userId/spaces`) метаданными `slug` и `description` для поддержки сквозного поиска в `megabrain-core` при сохранении границы двухуровневой приватности.

## ADDED Requirements

### Requirement: Метаданные Spaces для глобального поиска runtime
Внутренний эндпоинт `GET /internal/v1/users/:userId/spaces` SHALL возвращать для каждого Space пользователя поля `id`, `slug`, `title`, `description`, `role` и `status`, гарантируя строковое представление `description` (пустая строка при `NULL`) без раскрытия Spaces, в которых пользователь не состоит (концепт 2, 5; megabrain2-concept 11.10).

#### Scenario: Получение списка Spaces с полями slug и description
- **WHEN** технический аккаунт runtime запрашивает `GET /internal/v1/users/:userId/spaces` для участника активного Space с заполненным описанием и Space без описания
- **THEN** ответ `200 OK` содержит оба Space с точными полями `id`, `slug`, `title`, `description` (пустая строка при отсутствии описания), `role` и `status`
- **AND** Spaces других пользователей, в которых `:userId` не состоит, не включаются в ответ

#### Scenario: Сохранение обратной совместимости и статусов
- **WHEN** у пользователя есть активный и архивный Space и runtime запрашивает `GET /internal/v1/users/:userId/spaces`
- **THEN** в каждом элементе присутствуют прежние поля `id`, `title`, `role`, `status` вместе с новыми `slug` и `description`
- **AND** runtime может отфильтровать только `status === "active"` для области поиска

### Requirement: Граница двухуровневой приватности глобального поиска
Cortex MUST НЕ принимать, НЕ хранить и НЕ индексировать тексты личных диалогов, сообщений тредов или содержимое файлов Spaces; вся индексация и выполнение поисковых запросов выполняются исключительно в `megabrain-core` (концепт 2, 11; megabrain-spaces-concept 8.2).

#### Scenario: Отсутствие контентных полей в событиях и БД Cortex
- **WHEN** пользователь выполняет поиск или переписывается в чатах и Spaces
- **THEN** Cortex обслуживает только метаданные членства и события отзыва `mb.cortex.events` (`space.member_removed`, `space.archived`, `user.disabled`)
- **AND** ни один маршрут или таблица Cortex не сохраняет тексты сообщений, поисковые запросы пользователей или фрагменты файлов
