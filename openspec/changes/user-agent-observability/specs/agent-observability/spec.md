# agent-observability Specification

## Purpose

Обеспечивает хранение и выдачу метаданных запусков агентов, вызовов инструментов, согласований, watcher-ов, расхода токенов и аудита операций в cortex без раскрытия содержимого диалогов и файлов (модель Tier 1).

## ADDED Requirements

### Requirement: Потребление событий запусков из шины
Система SHALL идемпотентно потреблять события `mb.agent.events` (по `event_id`) в проекции Postgres (`agent_run`, `agent_run_event`, `agent_watch`, `usage_daily`) в одной транзакции, фиксируя при `run.started` `department_id` пользователя и связь с `run_grant` (концепт observability 5.1; 5.2).

#### Scenario: Первичная обработка и обогащение запуска
- **WHEN** из `mb.agent.events` поступает событие `run.started` для пользователя из департамента `dep_5`
- **THEN** в `agent_run` создаётся запись с `department_id = dep_5`, в `agent_run_event` сохраняется `event_id`
- **AND** начисление счётчиков в `usage_daily` при последующих событиях `turn.completed` и `tool.called` отражается атомарно

#### Scenario: Повторная доставка события брокером
- **WHEN** то же событие с уже обработанным `event_id` доставляется повторно
- **THEN** обработчик пропускает его без повторного увеличения счётчиков в `agent_run` и `usage_daily`

#### Scenario: Событие без необязательных полей нового контракта
- **WHEN** поступает событие схемы v1 без опциональных полей `kind`, `model`, `spaceId` или `errorCode`
- **THEN** проекции сохраняются с `null` в соответствующих колонках без сбоя консьюмера

### Requirement: Строго метаданная модель Tier 1
Проекции и API наблюдаемости SHALL хранить и возвращать только метаданные (идентификаторы, статусы, модель, имена инструментов, исходы, задержки, политики согласований, счётчики шагов и токенов, `artifactPath`) и MUST NOT хранить или возвращать промпты, ответы, аргументы инструментов, содержимое файлов или тексты черновиков (концепт observability 2; 4.1).

#### Scenario: Отсутствие содержимого в ленте хода запуска
- **WHEN** администратор запрашивает `GET /v1/admin/runs/:runId`
- **THEN** ответ содержит упорядоченные события с полями метаданных (`type`, `tool`, `outcome`, `durationMs`, `errorCode`, `policy`, `decision`, `artifactPath`)
- **AND** в ответе отсутствуют тексты запросов, ответы модели и аргументы вызовов инструментов

#### Scenario: Лишние поля в событии
- **WHEN** из шины приходит событие со структурой, выходящей за строгий перечень метаданных
- **THEN** консьюмер отбрасывает событие или игнорирует неразрешённые поля и не сохраняет содержимое в БД

### Requirement: Живой статус и остановка запусков через Temporal
Система SHALL через общий модуль Temporal сверять активные workflow (`ExecutionStatus = 'Running'`) и предоставлять операцию `POST /v1/admin/runs/:runId/cancel` с правом `admin:runs:stop` и обязательным полем `reason`, отправляющую сигнал отмены в Temporal и пишущую `run.cancelled` в `audit_record` (концепт observability 5.3; 6.1).

#### Scenario: Успешная остановка идущего запуска
- **WHEN** оператор с правом `admin:runs:stop` вызывает `POST /v1/admin/runs/:runId/cancel` с непустым `reason`
- **THEN** система отправляет сигнал отмены в Temporal для соответствующего workflow и записывает `audit_record` с `action = 'run.cancelled'` и `reason`

#### Scenario: Остановка без причины
- **WHEN** оператор вызывает `POST /v1/admin/runs/:runId/cancel` с пустым или отсутствующим `reason`
- **THEN** API отклоняет запрос с ошибкой валидации и не отправляет сигнал в Temporal

#### Scenario: Сверка зависшего запуска
- **WHEN** в `agent_run` запуск числится активным, а Temporal недоступен или workflow уже завершён без закрывающего события
- **THEN** список активности отмечает расхождение статуса по данным Temporal без блокировки ответа

### Requirement: API активности и расхода пользователя
Админ-API SHALL предоставлять маршруты `GET /v1/admin/users/:id/runs`, `GET /v1/admin/users/:id/usage`, `GET /v1/admin/users/:id/watches` и `GET /v1/admin/users/:id/space-summary` под правом `admin:users:read`, причём `space-summary` возвращает только агрегатные числа без имён и содержимого файлов (концепт observability 6.1; 4.3).

#### Scenario: Запуски и фильтры по пользователю
- **WHEN** администратор запрашивает `GET /v1/admin/users/:id/runs` с фильтрами `status`, `agentId`, `kind`, `spaceId`, `from`, `to`
- **THEN** API возвращает постраничный список запусков этого пользователя из `agent_run`

#### Scenario: Агрегированный расход токенов
- **WHEN** администратор запрашивает `GET /v1/admin/users/:id/usage`
- **THEN** API возвращает дневную и поагентно-модельную сводку из `usage_daily` (`runs_count`, `turns_count`, `tool_calls_count`, `denied_count`, токены)

#### Scenario: Метаданная сводка личного пространства
- **WHEN** администратор запрашивает `GET /v1/admin/users/:id/space-summary`
- **THEN** при настроенном сервисе Space API возвращает `{ spaceId, usedBytes, maxBytes, fileCount, artifactCount, activeGrantCount }` без списка файлов
- **AND** при не настроенном или недоступном сервисе Space возвращает статус `unavailable` без ошибки всей карточки пользователя

### Requirement: Глобальные API запусков и журнала агента
Админ-API SHALL предоставлять маршруты `GET /v1/admin/runs` (`admin:runs:read`), `GET /v1/admin/runs/:runId` (`admin:runs:read`, либо `admin:users:read` в рамках поддерева, либо `admin:agents:read`) и `GET /v1/admin/agents/:id/runs` (`admin:agents:read`) для глобальной активности, трассы хода и журнала агента (концепт observability 6.1).

#### Scenario: Карточка запуска со сводкой прав и дочерними запусками
- **WHEN** администратор запрашивает `GET /v1/admin/runs/:runId`
- **THEN** API возвращает заголовок запуска, упорядоченную по `seq` ленту событий из `agent_run_event`, список дочерних запусков по `parentRunId` и перечень допущенных инструментов из `run_permission_set`

#### Scenario: Журнал запусков агента
- **WHEN** автор агентов запрашивает `GET /v1/admin/agents/:id/runs`
- **THEN** API возвращает постраничный список запусков этого агента без текстов диалогов и аргументов

### Requirement: Область видимости руководителя подразделения
При отсутствии глобальных прав (`admin:runs:read`, `admin:audit:read`) вызывающий с правом `admin:users:read` SHALL видеть пользователей, запуски, расход и watcher-ы только тех пользователей, чей `departmentId` входит в его поддерево `Department.ancestors`; обращение к пользователю или запуску вне поддерева MUST отклоняться с `403` (концепт observability 6.2; 8).

#### Scenario: Пользователь из дочернего департамента
- **WHEN** руководитель департамента `D` вызывает `GET /v1/admin/users`, `GET /v1/admin/users/:id/runs` или `GET /v1/admin/runs/:runId` для подчинённого в поддереве `D`
- **THEN** API возвращает список или данные только подчинённых поддерева `D`

#### Scenario: Пользователь из соседнего департамента
- **WHEN** руководитель департамента `D` запрашивает карточку, запуски или `GET /v1/admin/runs/:runId` пользователя вне поддерева `D`
- **THEN** API возвращает отказ `403 Forbidden`

#### Scenario: Руководитель без департамента
- **WHEN** пользователь с ролью `unit-head` не привязан ни к одному департаменту и не имеет глобальных прав
- **THEN** выборка поддерева пуста и чужие пользователи и запуски недоступны

### Requirement: Расширенная фильтрация журнала аудита
Маршрут `GET /v1/audit` с правом `admin:audit:read` SHALL поддерживать фильтрацию по параметрам `actor`, `action`, `from` и `to` в дополнение к `subjectType`, `subjectId`, `page` и `limit` (концепт observability 6.1; 7.3).

#### Scenario: Фильтрация по исполнителю, действию и периоду
- **WHEN** офицер безопасности запрашивает `GET /v1/audit?actor=user:12&action=run.cancelled&from=2026-12-01T00:00:00Z&to=2026-12-10T23:59:59Z`
- **THEN** API возвращает только записи `audit_record`, удовлетворяющие всем указанным фильтрам, с общим числом совпадений
