# Design

## Context

Мотивация и границы изменения описаны в `proposal.md`.

Текущее состояние кодовой базы `megabrain-cortex`:
- Боковое меню админ-консоли (`admin/components/console.tsx`) содержит отдельный раздел `activity` (`admin/components/sections/activity.tsx`) с правом `admin:runs:read`. Маршрутизация разделов основана на `window.location.pathname` (`/{section}/{sub}`), где при отсутствии совпадения в `SECTIONS` выбирается первый доступный раздел (`visible[0]`), а `sub` для `agents` равен всему пути после `/agents/`.
- Карточка агента (`AgentCard` в `admin/components/sections/agents.tsx`) отображает только список версий и просмотр спецификации без вкладок. Подпуть `/agents/{id}/edit` обрабатывается до `AgentsSection` в `console.tsx` и открывает `BuilderEditor`.
- Повторно используемые компоненты наблюдаемости уже существуют: `RunTraceView` (`admin/components/sections/run-trace.tsx`) с режимами полного экрана и `embedded`, а также паттерн вкладок-пилюль в `UsersSection` (`admin/components/sections/users.tsx`).
- В `ObservabilityController` (`src/modules/observability/observability.controller.ts`) и `ObservabilityService` (`src/modules/observability/observability.service.ts`) маршрут `GET /v1/admin/runs` имеет фильтры `userId`, `agentId`, `spaceId`, `kind`, `status`, `from`, `to` и сверку с Temporal (`temporalStatus`, `liveStatus`, `stale`), а `GET /v1/admin/agents/:id/runs` сейчас принимает только `status`, `from`, `to`, `page`, `limit`, не сверяется с Temporal и не поддерживает фильтр по пользователю, версии, контуру и пространству.
- В ролевой модели (`src/database/seeds/roles/typical-roles.ts`) роль `agent-author` имеет `admin:agents:read`, но НЕ имеет `admin:users:read`, `unit-head` не имеет `admin:agents:read`, а `security-officer` и `client-admin` имеют `admin:agents:read`, `admin:runs:stop` и `admin:audit:read`.

## Goals / Non-Goals

**Goals:**
- Убрать пункт меню «Активность» из консоли и сосредоточить все сессии, трассы и телеметрию агента во вкладке внутри `/agents/{id}`.
- Обеспечить прямые URL-адреса и корректную навигацию браузера «Назад/Вперёд» для `/agents/{id}`, `/agents/{id}/telemetry` и `/agents/{id}/telemetry/{runId}`.
- Переиспользовать единую логику фильтрации и сверки Temporal в `ObservabilityService` между списком запусков и агрегатами телеметрии без расхождения чисел между KPI и таблицей сессий.
- Сохранить строгую приватность Tier 1 (никаких промптов, ответов модели, аргументов инструментов и имён файлов) и исключить зависимость вкладки агента от права `admin:users:read`.

**Non-Goals:**
- Изменение контракта событий Redpanda `mb.agent.events` или БД-схемы `megabrain-core`.
- Введение чартов/графиков, экспорта отчётов, алертов квот или Tier 2 доступа к диалогам.
- Удаление или поломка существующего backend API `GET /v1/admin/runs` (он сохраняется для обратной совместимости) и вкладки «Активность и расход» в карточке пользователя.

## Decisions

### 1. URL-маршрутизация вкладок агента и глубокие ссылки на трассу
**Решение:** Кодировать состояние карточки агента в пути браузера через `sub` внутри `AgentsSection`:
- `/agents/{id}` — карточка агента, вкладка «Версии» (по умолчанию);
- `/agents/{id}/telemetry` — вкладка «Сессии и телеметрия»;
- `/agents/{id}/telemetry/{runId}` — метаданная трасса `RunTraceView` внутри контекста агента (кнопка «Назад» ведёт на `/agents/{id}/telemetry`).

`console.tsx` по-прежнему перехватывает `{id}/edit` для конструктора (`sub?.endsWith("/edit")`), а остальной `sub` передаёт в `AgentsSection` (или разбирает первые сегменты пути с декодированием URI-компонентов).

**Альтернативы:**
- Хранить вкладку и `selectedRun` только в React-state или в query-параметрах (`?tab=telemetry&runId=...`). Отклонено: теряется глубокая ссылка при обновлении страницы или не согласуется с path-based маршрутизацией всей консоли (`/settings/llm`, `/agents/{id}/edit`).

### 2. Фильтр по пользователю без зависимости от `GET /v1/admin/users`
**Решение:** Добавить в `GET /v1/admin/agents/:id/runs` и `GET /v1/admin/agents/:id/usage` необязательный параметр `user` (свободный поиск по `email`, `firstName`/`lastName` или `user_ref`, `ILIKE '%' || q || '%'` через уже существующий `LEFT JOIN "user" u`), сохранив точный параметр `userId` (`<number>` или `user:<number>`). В UI фильтр по пользователю работает через текстовое поле (`user`) и по клику на строку пользователя в разбивке `byUser`.

**Альтернативы:**
- Подгружать выпадающий список из `GET /v1/admin/users`. Отклонено: пользователь с ролью `agent-author` не имеет права `admin:users:read` и получил бы `403`, а в крупных организациях полный справочник пользователей перегружает вкладку.

### 3. Источник данных и согласованность `GET /v1/admin/agents/:id/usage`
**Решение:** Вычислять `summary`, `byModel`, `byUser` и `daily` в `ObservabilityService.agentUsage` напрямую поверх отфильтрованной выборки `"agent_run" r LEFT JOIN "user" u` (единый SQL-билдер `WHERE` с `queryRuns`) и агрегированной подвыборки `"agent_run_event" e` по тем же `run_id` для подсчёта `turnsCount` (`e.type = 'turn.completed'`), `toolCallsCount` (`e.type = 'tool.called'`) и `deniedCount` (`e.outcome IN ('denied', 'rejected')` либо событие отказа политики).

Возвращаемая структура `GET /v1/admin/agents/:id/usage`:
- `summary`: `runsCount`, `runningCount`, `completedCount`, `failedCount`, `cancelledCount`, `turnsCount`, `toolCallsCount`, `deniedCount`, `inputTokens`, `outputTokens`, `totalTokens`, `avgDurationMs`.
- `byModel`: `{ modelProvider, modelId, runsCount, failedCount, turnsCount, toolCallsCount, deniedCount, inputTokens, outputTokens, totalTokens }[]`.
- `byUser`: `{ userId, userRef, userEmail, userName, runsCount, failedCount, totalTokens, lastStartedAt }[]` (сортировка по `totalTokens DESC, runsCount DESC`).
- `daily`: `{ day, runsCount, failedCount, totalTokens }[]` (сортировка `day DESC`).

**Альтернативы:**
- Читать `GET /v1/admin/agents/:id/usage` из таблицы `usage_daily`. Отклонено: `usage_daily` не хранит `status`, `kind` и `agent_version`, из-за чего при включении фильтров по статусу, контуру или версии KPI перестали бы совпадать с таблицей сессий. Использование единого фильтра по `agent_run` гарантирует точное совпадение цифр на экране.

### 4. Единый helper сверки живых workflow Temporal
**Решение:** Вынести логику сверки запусков со статусом `running` через `TemporalService.listRunningWorkflows` из `listRuns` в приватный метод `reconcileWithTemporal(res, filter)` в `ObservabilityService` и вызывать его как в `listRuns`, так и в `agentRuns`. При переданном `agentId` и опциональных `userId`/`spaceId` запрос в Temporal фильтруется по этому агенту.

**Альтернативы:**
- Проверять статус каждого запуска по отдельности. Отклонено: создаёт лишнюю нагрузку N+1 на Temporal Visibility API.

### 5. Декомпозиция UI и преемственность конструктора агентов
**Решение:** Вынести вкладку телеметрии агента в отдельный компонент `AgentTelemetryTab` (`admin/components/sections/agent-telemetry.tsx`) со встроенным `RunTraceView`, фильтрами, KPI-карточкой, разбивками (`byModel`, `byUser`, `daily`), пагинированной таблицей и диалогом остановки (`Confirm` с обязательной причиной). Компонент `LiveJournal` в `admin/components/builder/sections.tsx` продолжает обращаться к `GET /admin/agents/:id/runs` и не ломается благодаря сохранению полей ответа (`data`, `total`, `page`, `limit`).

**Альтернативы:**
- Разместить весь код телеметрии внутри `admin/components/sections/agents.tsx`. Отклонено: файл станет слишком большим и смешает управление версиями/каталогом с наблюдаемостью.

### 6. Удаление раздела «Активность» из меню
**Решение:** Убрать элемент `activity` из `SECTIONS` и импорт `ActivitySection` в `admin/components/console.tsx`, удалить файл `admin/components/sections/activity.tsx`, а в `admin/lib/i18n/*` удалить неиспользуемые ключи `activity.tsx` и добавить ключи для `agent-telemetry.tsx` и `agents.tsx`. Переход на `/activity` по прямой старой закладке безопасно открывает `visible[0]` без ошибки 404.

**Альтернативы:**
- Делать клиентский редирект с `/activity` на `/agents`. Отклонено: у роли `unit-head` нет права `admin:agents:read`, поэтому стандартный fallback `console.tsx` на `visible[0]` надёжнее для всех ролей.

## Risks / Trade-offs

- `[Повышенная нагрузка на БД при агрегации agent_run и agent_run_event за «всё время»]` → Период по умолчанию на UI устанавливается в «30 дней»; для ускорения фильтрации и агрегации по агенту добавить составной индекс `("tenant", "agent_id", "started_at")` на `agent_run` (или использовать CTE по ограниченному набору `run_id` с опорой на существующие индексы `IDX_agent_run_agent_id` и `IDX_agent_run_event_run_id`).
- `[Отсутствие единого экрана всех текущих running-запусков по всем агентам сразу]` → Компенсируется вкладкой «Активность и расход» у пользователя, разделом «Журнал аудита» и сохранённым API `GET /v1/admin/runs`; при необходимости кросс-агентный виджет можно вынести позже как отдельное расширение.
- `[Поломка существующих e2e-тестов, проверяющих nav-activity]` → Синхронно обновить сценарии в `test/e2e/admin-console.e2e-spec.ts` для проверки отсутствия `nav-activity`, работы вкладки `/agents/{id}/telemetry` и всех фильтров.

## Migration Plan

- Изменение обратно совместимо на уровне БД и HTTP API; при добавлении нового индекса на `agent_run` выполняется стандартная TypeORM-миграция без блокирующей перезаписи данных.
- Обновление словарей `admin/lib/i18n/keys.json` и 8 локалей проверяется командой `node admin/scripts/i18n-keys.mjs --check`.
- Откат (при необходимости): возврат записи `activity` в `console.tsx` и `ActivitySection`; аддитивный endpoint `GET /v1/admin/agents/:id/usage` и дополнительные query-фильтры ничему не мешают.
