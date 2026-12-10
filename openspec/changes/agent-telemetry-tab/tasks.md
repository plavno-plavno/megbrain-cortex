# Tasks

## 1. Backend: расширенный список запусков и телеметрия агента (`agent-telemetry`)

- [x] 1.1 Вынести сверку живых workflow Temporal в общий helper `reconcileWithTemporal` в `src/modules/observability/observability.service.ts`, расширить `GET /v1/admin/agents/:id/runs` в `observability.controller.ts` фильтрами `userId`, `user` (поиск по email, имени или `user_ref`), `spaceId`, `kind`, `version` в дополнение к `status`, `from`, `to` и подключить сверку Temporal к `agentRuns`. Проверка: `npm run build` завершается без ошибок и API возвращает `temporalStatus`, `liveStatus`, `stale`.
- [x] 1.2 Реализовать `agentUsage` и маршрут `GET /v1/admin/agents/:id/usage` (`admin:agents:read`) с расчётом `summary`, `byModel`, `byUser`, `daily` поверх единой фильтрации по `agent_run` и `agent_run_event` (строго Tier 1 метаданные, включая `400 invalid_date` и независимость от права `admin:users:read`). Проверка: сборка `npm run build` проходит и интеграционный запрос возвращает агрегированные метрики.
- [x] 1.3 Добавить и обновить E2E-тесты в `test/e2e/observability-api.e2e-spec.ts` (и при необходимости unit-тесты фильтрации) по всем сценариям `agent-telemetry`, включая доступ `agent-author` без `admin:users:read` и обратную совместимость `GET /v1/admin/runs` и `POST /v1/admin/runs/:runId/cancel`. Проверка: `npm run test:e2e -- --testPathPatterns="observability-api"` полностью зелёный.

## 2. Admin Console: навигация и маршрутизация карточки агента (`admin-console`)

- [x] 2.1 Удалить пункт меню «Активность» (`key: "activity"`) из `admin/components/console.tsx`, удалить `admin/components/sections/activity.tsx` и проверить fallback на первый доступный раздел при прямом открытии `/activity`. Проверка: `npm --prefix admin run typecheck && npm --prefix admin run lint` проходят без ошибок.
- [x] 2.2 Обновить `admin/components/sections/agents.tsx` для разбора подмаршрутов `/agents/{id}`, `/agents/{id}/telemetry` и `/agents/{id}/telemetry/{runId}` (сохранив перехват `/agents/{id}/edit` для конструктора) и добавить переключатель вкладок «Версии» и «Сессии и телеметрия» в `AgentCard`. Проверка: `npm --prefix admin run typecheck` и переход по URL между вкладками.
- [x] 2.3 Расширить типы и чистые helper-ы наблюдаемости (`AgentUsageResponse`, `AgentTelemetryFilters`, расчёт пресетов периода `24h`/`7d`/`30d`/всё время и success rate) в `admin/lib/observability.ts` и добавить unit-тесты в `admin/lib/observability.test.ts`. Проверка: `npm --prefix admin test` полностью проходит.

## 3. Admin Console: вкладка «Сессии и телеметрия» и трасса запуска (`admin-console`)

- [x] 3.1 Реализовать `AgentTelemetryTab` (`admin/components/sections/agent-telemetry.tsx`): панель фильтров (пользователь `user`, пресеты периода и произвольные даты `from`/`to`, статус, контур `kind`, пространство `spaceId`, версия агента, кнопка сброса), сводку KPI и разбивки «По моделям», «По пользователям» (с быстрым фильтром по клику) и «По дням». Проверка: `npm --prefix admin run typecheck && npm --prefix admin run lint`.
- [x] 3.2 Добавить во вкладку `AgentTelemetryTab` таблицу сессий с пагинацией, бейджем расхождения `stale` («неактивен в Temporal»), аудируемым действием «Стоп» (`admin:runs:stop` через `Confirm` с обязательной причиной) и переходом в `RunTraceView` по `/agents/{id}/telemetry/{runId}` (с дочерними запусками и возвратом назад во вкладку); проверить совместимость `LiveJournal` в `admin/components/builder/sections.tsx`. Проверка: `npm --prefix admin run build` завершается успешно.
- [x] 3.3 Обновить `admin/lib/i18n/keys.json` и переводы во всех 8 локалях (`en`, `de`, `es`, `fi`, `pl`, `sv`, `ar`, `ur`) для новых строк `agent-telemetry.tsx` и `agents.tsx` и убрать удалённые строки `activity.tsx`. Проверка: `node admin/scripts/i18n-keys.mjs --check` и `npm --prefix admin test` проходят без расхождений.
- [x] 3.4 Обновить и расширить Playwright E2E-тесты в `test/e2e/admin-console.e2e-spec.ts` под все сценарии `admin-console` (отсутствие `nav-activity`, fallback `/activity`, переключение вкладок агента, фильтрация по пользователю/датам/статусу/версии, быстрый фильтр по `byUser`, остановка запуска с записью в аудите, скрытие «Стоп» для `agent-author`, прямая ссылка на `/agents/{id}/telemetry/{runId}`). Проверка: `npm run test:e2e -- --testPathPatterns="admin-console"` полностью проходит.

## 4. Интеграционная проверка

- [x] 4.1 Выполнить сквозную проверку backend и admin после всех правок (`npm run build`, `npm --prefix admin run typecheck`, `npm --prefix admin run lint`, `npm --prefix admin test`, `npm --prefix admin run build`, `node admin/scripts/i18n-keys.mjs --check`, `npm run test:e2e -- --testPathPatterns="observability-api|admin-console"`), сверив покрытие каждого сценария из `test-plan.md`.

## Workflow follow-up

- После реализации и приёмки архивировать изменение командой `openspec archive agent-telemetry-tab` и синхронизировать `openspec/specs/`.
