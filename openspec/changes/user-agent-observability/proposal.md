# Proposal

## Why

Сейчас `megabrain-core` публикует метаданные жизненных циклов запусков в топик `mb.agent.events` Redpanda, а `megabrain-cortex` хранит выданные токены (`run_grant`) и записи аудита (`audit_record`), но не потребляет события из Redpanda и не предоставляет в консоли администратора экранов для расследования запусков, просмотра расхода токенов, остановки зависших задач и просмотра журнала аудита. При этом ретенция Temporal на стенде составляет 7 дней, а право `admin:users:read` у роли `unit-head` не ограничено поддеревом департаментов.

## What Changes

Реализация этапа 1 концепта `docs/concept/megabrain-observability-concept.md` в `megabrain-cortex`:

- **Потребитель событий `ObservabilityConsumer` (`mb.agent.events`)**: новый модуль наблюдаемости с `kafkajs`-консьюмером группы `cortex-observability`, идемпотентно сохраняющий события (по `event_id`) в проекции Postgres: `agent_run`, `agent_run_event`, `agent_watch`, `usage_daily` с обогащением `department_id` пользователя и `run_grant`.
- **Общий `TemporalModule`**: вынос ленивого `@temporalio/client` из `ProvisioningService` в общий модуль для запроса активных workflow (`ExecutionStatus = 'Running'`) и аудируемой остановки запуска (`cancelSignal` + запись в `audit_record`).
- **Строгая приватность Tier 1 (только метаданные)**: во всех проекциях, API и экранах консоли отображаются и хранятся только метаданные (идентификаторы, типы, модели, имена инструментов, исходы, задержки, политики согласований, счётчики шагов и токенов, `artifactPath`) без промптов, ответов, аргументов инструментов, содержимого файлов Space и текстов черновиков.
- **Ограничение области видимости `unit-head` по `Department.ancestors`**: при отсутствии глобальных прав (`admin:runs:read` / `admin:audit:read`) просмотр списка пользователей, карточек пользователей, запусков, расхода и watcher-ов фильтруется по поддереву управляемых департаментов (`403` на пользователя вне поддерева).
- **Админ-API наблюдаемости и расширенный аудит**:
  - `GET /v1/admin/users/:id/runs`, `GET /v1/admin/users/:id/usage`, `GET /v1/admin/users/:id/watches`, `GET /v1/admin/users/:id/space-summary` (прокси агрегированной сводки квоты без имён/содержимого файлов);
  - `GET /v1/admin/runs`, `GET /v1/admin/runs/:runId` (заголовок запуска, упорядоченная лента `agent_run_event`, дочерние запуски по `parentRunId`, сводка выданных инструментов из `run_permission_set`), `POST /v1/admin/runs/:runId/cancel` (обязательный `reason`, `admin:runs:stop`);
  - `GET /v1/admin/agents/:id/runs`;
  - расширение `GET /v1/audit` фильтрами `actor`, `action`, `from`, `to` (в дополнение к `subjectType`, `subjectId`, `page`, `limit`).
- **Экраны админ-консоли (`admin/`)**:
  - вкладка «Активность и расход» в карточке пользователя (запуски, расход по моделям/агентам, watches, агрегированная сводка Space);
  - карточка запуска и лента «Ход» с только метаданными;
  - раздел «Активность» (`admin:runs:read`) с активными/недавними запусками, фильтрами и аудируемым действием «Стоп»;
  - раздел «Журнал аудита» (`admin:audit:read`) поверх `GET /v1/audit`;
  - включение вкладки «Журнал запусков» (`journal`) в конструкторе агентов (`admin/components/builder/editor.tsx`) на живых данных `GET /v1/admin/agents/:id/runs` вместо фикстуры `PAYMENTS_RECON`.

**Отложено на следующие этапы** (`megabrain-observability-concept.md`, раздел 9, этапы 2–3):

- принудительные дневные/месячные квоты и бюджеты токенов на роль, департамент и Space поверх `usage_daily` (этап 2);
- потребление потока `mb.space.events` от `@megabrain/space` (загрузки, закрепления, смены грантов файлов) (этап 2);
- единый топик `mb.audit` и экспорт в SIEM (JSONL / webhook / syslog) (этап 3);
- двухключевой (dual-approved) break-glass просмотр полных транскриптов диалогов с обязательным обоснованием и записью в `mb.audit` (этап 3).

**Зависимости от смежного репозитория `megabrain-core`** (вне рамок редактирования данного репозитория): аддитивные опциональные поля `AgentEvent` (`kind`, `spaceId`, `threadId`, `conversationId`, `model`, `errorCode`, `artifactPath`, `decidedByUserId`, `reason`), фиксы `classify()` / `tool_unavailable` / flush `turn.completed`, upsert `SA_STATUS` / `SA_SPACE` и эндпоинт `GET /v1/internal/spaces/:tenant/:spaceId/summary`. До их выката проекции и API cortex корректно работают с текущими событиями схемы v1 (опциональные поля трактуются как `null`), а `space-summary` возвращает `unavailable` при отсутствии настройки сервиса Space.

## Capabilities

### New Capabilities

- `agent-observability`: потребление `mb.agent.events` в проекции Postgres (`agent_run`, `agent_run_event`, `agent_watch`, `usage_daily`), общий `TemporalModule` для сверки активных workflow и остановки запусков, админ-API наблюдаемости, расширение фильтров `GET /v1/audit`, строгая модель приватности Tier 1 и row-level фильтрация `unit-head` по `Department.ancestors`.

### Modified Capabilities

- `admin-console`: расширение требований «Разделы по правам» и «Раздел «Пользователи»» (вкладка «Активность и расход», ограничение `unit-head`), добавление экранов «Активность», «Журнал аудита», детального просмотра хода запуска «Ход» и включение живого «Журнала запусков» в конструкторе агентов.

## Impact

- **Бэкенд (`src/`)**:
  - новый модуль `src/modules/temporal/` (`TemporalModule`, `TemporalService`), рефакторинг `src/modules/provisioning/provisioning.service.ts`;
  - новый модуль `src/modules/observability/` (`ObservabilityModule`, `ObservabilityConsumer`, `ObservabilityService`, `ObservabilityController`, сущности `AgentRun`, `AgentRunEvent`, `AgentWatch`, `UsageDaily`) + миграция Postgres;
  - доработка `src/modules/audit/` (новые фильтры `actor`, `action`, `from`, `to` в `AuditController` / `AuditService`);
  - доработка `src/modules/console/console.controller.ts` (row-level фильтрация `unit-head` по `Department.ancestors` для `admin:users:read` / `admin:users:read-one`);
  - права и сиды (`src/database/seeds/roles/typical-roles.ts`): права `admin:runs:read`, `admin:runs:stop` и выдача соответствующих прав ролям `client-admin`, `security-officer`.
- **Конфигурация (`src/config/`)**: опциональные настройки Redpanda-брокеров для консьюмера наблюдаемости и URL/токена `@megabrain/space` для `space-summary`.
- **Консоль администратора (`admin/`)**: новые секции `activity`, `audit`, компонент трассы запуска «Ход», вкладка «Активность и расход» в `admin/components/sections/users.tsx`, активация раздела `journal` в `admin/components/builder/editor.tsx` и `sections.tsx`.
- **Документация**: источник требований — `docs/concept/megabrain-observability-concept.md`.
