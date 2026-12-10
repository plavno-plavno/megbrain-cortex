# Design: user-agent-observability

## Context

Мотивация описана в [proposal.md](./proposal.md). В `megabrain-cortex` уже есть:
- `kafkajs` (используется в `OutboxPublisher` в `src/modules/outbox/outbox.publisher.ts`), `@temporalio/client` (используется в `ProvisioningService` в `src/modules/provisioning/provisioning.service.ts`), `AuditService` + `AuditRecord` (`src/modules/audit/`), `RunGrant` + `RunPermissionSet` (`src/modules/runs/run.entity.ts`).
- `Department.ancestors` (`int[]` с триггерным сопровождением и GIN-индексом в `src/database/migrations/1796728000000-OrgStructure.ts`).
- Консоль `admin/` на Next.js с динамически подгружаемыми секциями (`admin/components/console.tsx`) и конструктором агентов (`admin/components/builder/editor.tsx`, где `journal` сейчас в массиве `HIDDEN`).

События `mb.agent.events` уже описаны строгой схемой `AgentEvent` в `@megabrain/contracts` (`schema: 1`), а `megabrain-core` добавляет к ней опциональные поля (`kind`, `spaceId`, `threadId`, `conversationId`, `model`, `errorCode`, `artifactPath`, `decidedByUserId`, `reason`).

## Goals / Non-Goals

**Goals:**
- Идемпотентная проекция `mb.agent.events` в Postgres (`agent_run`, `agent_run_event`, `agent_watch`, `usage_daily`) с сохранением истории дольше 7-дневной ретенции Temporal.
- Переиспользуемый `TemporalModule` для запроса живых workflow и аудируемой отмены запуска без дублирования подключений.
- Полное соблюдение Tier-1 приватности (никаких промптов, ответов, аргументов инструментов и содержимого файлов в БД и ответах API).
- Строгая row-level изоляция `unit-head` по `Department.ancestors` во всех эндпоинтах пользователей, запусков, расхода и watcher-ов.
- Экраны консоли: вкладка «Активность и расход» пользователя, детальный просмотр «Ход», глобальная «Активность», «Журнал аудита» и живой «Журнал запусков» конструктора.

**Non-Goals:**
- Принудительное ограничение квот/бюджетов токенов, потребление `mb.space.events`, экспорт `mb.audit` в SIEM и break-glass просмотр транскриптов (отложены на этапы 2–3).
- Изменения кода в репозиториях `megabrain-core` и `megabrain-client` (здесь фиксируются только контракты интеграции и устойчивость к отсутствию новых опциональных полей).

## Decisions

### 1. Выделение общего `TemporalModule`
- **Решение:** Вынести ленивое создание `Connection` + `Client` (`@temporalio/client`) из `ProvisioningService` в новый глобальный/импортируемый модуль `src/modules/temporal/` (`TemporalModule`, `TemporalService`). `ProvisioningService` и `ObservabilityService` используют `TemporalService`.
- **Почему:** Единый пул gRPC-подключений к Temporal, единая обработка отключённого Temporal (`CORTEX_TEMPORAL_ADDRESS` не задан → `enabled === false`), единое закрытие в `onModuleDestroy`.
- **Методы `TemporalService`:**
  - `getClient(): Promise<Client>` (бросает `ServiceUnavailableException` при отключённом Temporal);
  - `listRunningWorkflows(filter: { tenant: string; userId?: string; agentId?: string; spaceId?: string })` через Temporal Visibility API (`ExecutionStatus = 'Running'` и Search Attributes `SA_USER`, `SA_AGENT`, `SA_SPACE` при их наличии);
  - `cancelRunWorkflow(workflowId: string, reason: string)` — отправка сигнала отмены `cancelSignal` (либо `handle.cancel()` при отсутствии обработчика сигнала, с приоритетом `cancelSignal` согласно концепту 5.3).
- **Альтернатива:** Отдельное подключение в `ObservabilityModule` — отвергнуто из-за дублирования логики реконнекта и удвоения соединений.

### 2. Идемпотентный `ObservabilityConsumer` на `kafkajs` и модель проекций Postgres
- **Решение:** В `src/modules/observability/` создать `ObservabilityConsumer` (`OnModuleInit` / `OnModuleDestroy`, управляемый флагом `CORTEX_OBSERVABILITY_CONSUMER_AUTOSTART !== 'false'` и наличием `CORTEX_KAFKA_BROKERS` / `KAFKA_BROKERS`), использующий группу `cortex-observability` и подписку на `AGENT_EVENTS_TOPIC` (`mb.agent.events`). Для тестируемости выделить метод `ingestEvents(events: unknown[]): Promise<IngestResult>`, который вызывается как консьюмером Kafka, так и напрямую в unit/e2e тестах без брокера.
- **Схема таблиц (миграция Postgres):**
  - `agent_run`: PK `run_id` (`varchar(200)`), `tenant`, `user_id` (`int`, nullable если внешний `userRef` не распарсился, но индекс по `user_id`), `user_ref` (`varchar(100)`), `department_id` (`int`, nullable — снимок `user.departmentId` на момент `run.started`), `agent_id`, `agent_version` (`int`), `kind` (`varchar(32)`, nullable: `'harness' | 'farm' | 'space_thread'`), `parent_run_id`, `space_id`, `thread_id`, `conversation_id`, `model_provider`, `model_id`, `status` (`varchar(32)` — `'running' | 'completed' | 'failed' | 'cancelled' | 'limit_exceeded' | 'timed_out'`), `error_code`, `reason`, `steps` (`int`), `input_tokens` (`bigint`/`int`), `output_tokens` (`bigint`/`int`), `total_tokens` (`bigint`/`int`), `duration_ms` (`int`, nullable), `started_at`, `completed_at`, `updated_at`.
  - `agent_run_event`: PK `event_id` (`varchar(300)`), `run_id` (`varchar(200)` — индекс `(run_id, seq, at)`), `seq` (`int`, извлекается из `${workflowId}@${runId}#${seq}` или инкрементируется по порядку поступления), `type` (`varchar(50)`), `at` (`timestamptz`), `tool`, `tool_call_id`, `outcome`, `error_code`, `duration_ms`, `request_id`, `policy`, `decision`, `decided_by`, `decided_by_user_id`, `turn` (`int`), `steps` (`int`), `usage_json` (`jsonb`), `artifact_path` (`text`).
  - `agent_watch`: PK `watch_id` (`varchar(200)`), `tenant`, `user_id`, `user_ref`, `department_id`, `agent_id`, `agent_version`, `status` (`varchar(32)` — `'active' | 'fired' | 'cancelled' | 'expired' | 'max_checks' | 'errors' | 'revoked'`), `checks` (`int`), `reason`, `expires_at`, `created_at`, `completed_at`.
  - `usage_daily`: уникальный ключ `(day, tenant, user_ref, agent_id, model_id, space_id)` (используются пустые строки `''` вместо `NULL` в `model_id`/`space_id` или нормализованный суррогатный/составной ключ, чтобы Postgres `ON CONFLICT` работал детерминированно без дублей на `NULL`!), `user_id`, `department_id`, `model_provider`, `runs_count`, `turns_count`, `tool_calls_count`, `denied_count`, `input_tokens`, `output_tokens`, `total_tokens`.
- **Идемпотентность и порядок событий:**
  - Внутри `DataSource.transaction`: `INSERT INTO agent_run_event (...) VALUES (...) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`. Если строка не вставлена — событие уже обработано, транзакция завершается без изменения счётчиков.
  - Если `turn.completed` или `tool.called` приходит раньше `run.started` (переупорядочение между партициями/повторами), создаётся минимальная заглушка `agent_run` (`INSERT ... ON CONFLICT DO NOTHING`), которую `run.started` позже дополнит `parent_run_id`, `started_at`, `department_id`, `kind`, `space_id`.
  - Токены в `usage_daily` инкрементируются по `turn.completed`; на `run.completed` обновляются итоговые поля `agent_run` (`status`, `duration_ms`, `completed_at`, `reason`, и fallback-токены, только если до этого не было ни одного `turn.completed`, чтобы не задвоить).
- **Tier-1 фильтрация на входе:** Валидация входящего JSON выполняется строгой Zod-схемой метаданных (расширение `AgentEvent` с допустимыми опциональными полями этапа 1; любые неизвестные поля диалога/аргументов отбрасываются или приводят к отклонению в dead-letter лог без сохранения в БД).

### 3. Row-Level Scoping для `unit-head`
- **Решение:** Ввести общий helper/сервис разрешения области видимости (`ObservabilityScopeService` или метод в `DepartmentsAdminService`), который для текущего `req.user` проверяет:
  - Если у пользователя есть глобальное право `admin:runs:read` или `admin:audit:read` — область не ограничена (`scope = 'all'`).
  - Иначе (типичный `unit-head` с `admin:users:read` / `admin:users:read-one`) определяются управляемые департаменты: `SELECT id FROM departments WHERE $1 = ANY(ancestors) OR id = $1` для `req.user.department.id` (и если у пользователя нет `department` — поддерево пусто).
- **Применение:**
  - `ConsoleController.userList` (`GET /v1/admin/users`) и `ConsoleController.userCard` (`GET /v1/admin/users/:id`) применяют ту же проверку поддерева: чужой `:id` возвращает `403 Forbidden`.
  - `ObservabilityController`: `GET /v1/admin/users/:id/{runs,usage,watches,space-summary}` проверяет, что целевой `:id` входит в поддерево вызывающего (`403` при выходе за пределы).
  - `GET /v1/admin/runs/:runId`: доступен при наличии `admin:runs:read`, либо `admin:users:read` (если инициирующий `user_id` запуска входит в поддерево вызывающего, иначе `403`), либо `admin:agents:read` (для метаданных запуска в конструкторе).
- **Альтернатива:** Разделять права `admin:users:read` и `admin:users:read:subtree` — отвергнуто на этапе 1, чтобы не ломать существующие роли в БД и `typical-roles.ts` и следовать концепту 6.2.

### 4. Прокси `space-summary` и живая сверка статусов
- **Решение:** Конфигурация `cortex.config.ts` дополняется опциональными `CORTEX_SPACE_URL` и `CORTEX_SPACE_TOKEN` (либо техническим токеном). `GET /v1/admin/users/:id/space-summary` запрашивает `${spaceUrl}/v1/internal/spaces/${tenant}/personal:${userRef}/summary` (или legacy `/${userRef}/summary` по контракту) с коротким таймаутом (2s) и валидирует ответ строгой Zod-схемой, пропуская только числовые поля (`spaceId`, `usedBytes`, `maxBytes`, `fileCount`, `artifactCount`, `activeGrantCount`). При отсутствии конфигурации или ошибке сети/404 возвращается `{ status: 'unavailable' }` с HTTP 200 (чтобы вкладка в карточке пользователя не падала).
- **Сверка Temporal в `GET /v1/admin/runs`:** При запросе активных или недавних запусков, если `TemporalService.enabled`, подтягиваются `ExecutionStatus = 'Running'` workflow; запуски, отмеченные в `agent_run` как `running`, но отсутствующие в Temporal среди `Running` (и старше безопасного порога, напр. 60с), помечаются флагом `stale: true` / актуальным статусом без блокировки ответа при недоступности Temporal.

### 5. Права и сиды ролей (`typical-roles.ts`)
- Ввести `@Permission` метаданные:
  - `admin:runs:read` — просмотр глобальной активности и запусков;
  - `admin:runs:stop` — остановка идущих запусков через Temporal.
- В `TYPICAL_ROLES` (`src/database/seeds/roles/typical-roles.ts`):
  - `client-admin` (`admin: ['*']`) получает все новые `admin:*` права автоматически;
  - `security-officer` получает `admin:runs:read` и `admin:runs:stop` (в дополнение к уже имеющемуся `admin:audit:read`);
  - `unit-head` сохраняет `admin:users:read`, `admin:users:read-one`, `admin:departments:read`, `admin:devices:read` (без `admin:runs:read` и `admin:audit:read`, поэтому на него действует subtree scoping);
  - `agent-author` уже имеет `admin:agents:read`, что открывает `GET /v1/admin/agents/:id/runs` и просмотр `GET /v1/admin/runs/:runId` метаданных без глобального `admin:runs:read`.

### 6. Архитектура UI в `admin/`
- В `admin/components/console.tsx`:
  - Добавить в `SECTIONS`: `{ key: "activity", label: "Активность", icon: Activity, need: ["admin:runs:read"] }` и `{ key: "audit", label: "Журнал аудита", icon: ScrollText, need: ["admin:audit:read"] }`.
  - В `UsersSection` (`admin/components/sections/users.tsx`): добавить переключение вкладок в `UserCardView`: «Профиль и роли», «Устройства», «Активность и расход» (лента запусков, карточки расхода по моделям, watches, квота Space).
  - Новый компонент `RunTraceView` (экран/панель «Ход» запуска, переиспользуемая из карточки пользователя, раздела «Активность» и журнала конструктора): заголовок (модель, токены, статус, политика, дочерние запуски) + хронологическая лента событий из `agent_run_event` + список допущенных инструментов из `run_permission_set`.
  - В `admin/components/builder/editor.tsx`: убрать `"journal"` из `HIDDEN` (`const HIDDEN: SectionKey[] = ["launch", "approvals"];`), обновить `admin/components/builder/sections.tsx` (`Journal`) для загрузки `GET /v1/admin/agents/${agentId}/runs` и перехода к `RunTraceView`, удалив зависимость от фикстуры `PAYMENTS_RECON.journal` в рабочем редакторе.

## Risks / Trade-offs

- **Нагрузка и рост `agent_run_event`** → Индексы по `(run_id, seq, at)` и `(at)`; в будущем (этап 2+) добавляется партиционирование по месяцам/ретенция.
- **Отставание `ObservabilityConsumer` от `mb.agent.events` или недоступность Kafka на стенде** → Вынос бизнес-логики ингестии в чистый транзакционный сервис `ingestEvents`, запускаемый и без брокера в тестах; консьюмер стартует неблокирующе с экспоненциальным реконнектом.
- **`NULL` в составном ключе `usage_daily`** → В Postgres `UNIQUE (day, tenant, user_ref, agent_id, model_id, space_id)` не дедуплицирует `NULL`; заменяем пустые значения `model_id` и `space_id` на `''` в БД и преобразуем обратно в `null` на уровне API.
- **Конфликт между тестами `admin/lib/builder/builder.test.ts` и удалением `journal` из `HIDDEN`** → Сохраняем типы/фикстуру `PAYMENTS_RECON` только если они используются unit-тестами схемы формы (`builder.test.ts`), а компонент `Journal` в `sections.tsx` переводим на реальный API-запрос.

## Migration Plan

1. Создать TypeORM-миграцию для таблиц `agent_run`, `agent_run_event`, `agent_watch`, `usage_daily` и необходимых индексов.
2. Повторный запуск сида ролей (`npm run seed:run`) добавит `admin:runs:read` и `admin:runs:stop` для `client-admin`, `security-officer` и `superuser` (механизм `seededPermissions` не затронет вручную изменённые роли).
3. Откат: откат миграции `migration:revert` удаляет 4 новые таблицы без влияния на существующие таблицы `run_grant`, `audit_record`, `user`.
