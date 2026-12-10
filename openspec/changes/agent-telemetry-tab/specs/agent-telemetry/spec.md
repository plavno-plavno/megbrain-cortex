# agent-telemetry Specification

## Purpose

Обеспечивает backend API строго метаданной телеметрии, расширенной фильтрации сессий и сверки живых workflow Temporal в разрезе конкретного агента для вкладки телеметрии в консоли администратора и конструктора агентов.

## ADDED Requirements

### Requirement: Расширенный список сессий и запусков агента
Маршрут `GET /v1/admin/agents/:id/runs` (`admin:agents:read`) SHALL возвращать постраничный список запусков агента в модели Tier 1 с фильтрацией по `userId`, `user`, `status`, `kind`, `spaceId`, `version`, `from` и `to` (концепт observability 2; 6.1).

#### Scenario: Фильтрация по пользователю и периоду дат
- **WHEN** вызывается `GET /v1/admin/agents/:id/runs?user=elena&from=2026-12-01&to=2026-12-10`
- **THEN** API возвращает только запуски этого агента за указанный период, чьи пользователи совпадают по `email`, имени или `user_ref`

#### Scenario: Фильтрация по версии, контуру и пространству
- **WHEN** вызывается `GET /v1/admin/agents/:id/runs` с параметрами `version`, `kind` и `spaceId`
- **THEN** API возвращает запуски агента, удовлетворяющие всем указанным фильтрам и пагинации `page`/`limit`

#### Scenario: Невалидный формат даты
- **WHEN** в `GET /v1/admin/agents/:id/runs` передан некорректный параметр `from` или `to`
- **THEN** API отклоняет запрос с кодом `400` и ошибкой `invalid_date`

#### Scenario: Модель Tier 1 без содержимого диалогов
- **WHEN** вызывается `GET /v1/admin/agents/:id/runs`
- **THEN** каждая запись содержит только метаданные (`runId`, `userRef`, `userEmail`, `userName`, `agentVersion`, `kind`, `spaceId`, `modelId`, `status`, `steps`, токены, `durationMs`, метки времени) без промптов, ответов и аргументов инструментов

### Requirement: Сверка живых workflow Temporal в списке запусков агента
При наличии активных запусков (`status = running`) маршрут `GET /v1/admin/agents/:id/runs` SHALL сверять их с workflow в Temporal и возвращать `temporalStatus`, а также поля `liveStatus` и `stale` без блокировки ответа при недоступности Temporal (концепт observability 5.3; 6.1).

#### Scenario: Живой запуск подтверждён в Temporal
- **WHEN** запуск агента имеет статус `running` и его workflow присутствует в выборке активных workflow Temporal
- **THEN** ответ содержит `temporalStatus = 'ok'`, а у запуска указано `liveStatus = 'running'` и `stale = false`

#### Scenario: Зависший запуск не найден в Temporal
- **WHEN** запуск агента имеет статус `running`, не обновлялся более 60 секунд и отсутствует среди активных workflow Temporal
- **THEN** ответ отмечает его полями `liveStatus = 'not_running'` и `stale = true`

#### Scenario: Temporal недоступен при запросе списка
- **WHEN** клиент Temporal возвращает ошибку или не настроен
- **THEN** API отвечает `200 OK` с `temporalStatus = 'unavailable'`, а для запусков со статусом `running` возвращает `liveStatus = 'unknown'` и `stale = false`

### Requirement: Агрегированная телеметрия агента
Маршрут `GET /v1/admin/agents/:id/usage` (`admin:agents:read`) SHALL возвращать строго метаданную сводку телеметрии агента (`summary`, `byModel`, `byUser`, `daily`) с теми же фильтрами `userId`, `user`, `status`, `kind`, `spaceId`, `version`, `from` и `to` без зависимости от права `admin:users:read` (концепт observability 2; 5.2; 6.1).

#### Scenario: Сводка и разбивки телеметрии агента
- **WHEN** оператор с правом `admin:agents:read` запрашивает `GET /v1/admin/agents/:id/usage`
- **THEN** ответ содержит `summary` (`runsCount`, `runningCount`, `completedCount`, `failedCount`, `cancelledCount`, `turnsCount`, `toolCallsCount`, `deniedCount`, `inputTokens`, `outputTokens`, `totalTokens`, `avgDurationMs`) и разбивки `byModel`, `byUser` и `daily`

#### Scenario: Синхронная фильтрация с таблицей сессий
- **WHEN** к `GET /v1/admin/agents/:id/usage` применяются фильтры `user`, `from`, `to`, `status`, `kind`, `spaceId` или `version`
- **THEN** агрегаты `summary`, `byModel`, `byUser` и `daily` пересчитываются строго по тем же отфильтрованным запускам и их событиям `tool.called` и `turn.completed`

#### Scenario: Доступ автора агентов без права просмотра всех пользователей
- **WHEN** пользователь только с ролью `agent-author` (без `admin:users:read`) запрашивает `GET /v1/admin/agents/:id/usage?user=ivan` и `GET /v1/admin/agents/:id/runs?user=ivan`
- **THEN** API успешно возвращает отфильтрованную телеметрию и сессии этого агента без возврата ошибки `403`

#### Scenario: Невалидный формат даты в запросе телеметрии
- **WHEN** в `GET /v1/admin/agents/:id/usage` передан некорректный параметр `from` или `to`
- **THEN** API отклоняет запрос с кодом `400` и ошибкой `invalid_date`

### Requirement: Обратная совместимость глобального API запусков
Маршруты `GET /v1/admin/runs` (`admin:runs:read`) и `POST /v1/admin/runs/:runId/cancel` (`admin:runs:stop`) SHALL сохранять текущий контракт, сверку Temporal и запись `run.cancelled` в журнал аудита для внешних клиентов и остановки запусков из карточки агента (концепт observability 5.3; 6.1).

#### Scenario: Глобальный endpoint запусков остаётся доступным
- **WHEN** внешний клиент с правом `admin:runs:read` вызывает `GET /v1/admin/runs`
- **THEN** API продолжает возвращать глобальный постраничный список запусков со сверкой Temporal

#### Scenario: Остановка запуска из карточки агента аудируется
- **WHEN** офицер безопасности с правом `admin:runs:stop` останавливает запуск через `POST /v1/admin/runs/:runId/cancel` с указанием `reason`
- **THEN** система отправляет сигнал отмены в Temporal и записывает событие `run.cancelled` с причиной в `audit_record`
