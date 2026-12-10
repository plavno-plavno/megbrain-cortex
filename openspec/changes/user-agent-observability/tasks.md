# Tasks

## 1. Общий TemporalModule и конфигурация

- [x] 1.1 Вынести ленивое подключение и клиент `@temporalio/client` из `src/modules/provisioning/provisioning.service.ts` в общий модуль `src/modules/temporal/` (`TemporalModule`, `TemporalService`) с методами `listRunningWorkflows` и `cancelRunWorkflow`, перевести `ProvisioningService` на `TemporalService`; проверка: unit-тесты `TemporalService` (`npm test`) и регрессионный прогон E2E `user-provisioning` (`npm run test:e2e`).
- [x] 1.2 Добавить опциональные переменные `CORTEX_KAFKA_BROKERS`, `CORTEX_SPACE_URL`, `CORTEX_SPACE_TOKEN` и `CORTEX_OBSERVABILITY_CONSUMER_AUTOSTART` в `src/config/cortex.config.ts` и `config.type.ts`; проверка: unit-тест валидации конфигурации (`npm test`).

## 2. Проекции Postgres и ObservabilityConsumer

- [x] 2.1 Создать TypeORM-сущности `AgentRun`, `AgentRunEvent`, `AgentWatch`, `UsageDaily` и миграцию Postgres (индексы по `user_id`, `department_id`, `agent_id`, `space_id`, `(run_id, seq, at)` и уникальный ключ `usage_daily` с нормализованными не-null ключами); проверка: `npm run migration:run` и `npm run migration:revert` на базе разработки.
- [x] 2.2 Реализовать строгую Tier-1 Zod-схему метаданных `AgentEvent` (поддержка новых опциональных полей и совместимость со старыми событиями схемы v1 без них) и `ObservabilityConsumer` (`kafkajs`, группа `cortex-observability`, топик `mb.agent.events`, метод `ingestEvents`); проверка: unit-тесты разбора событий, отбрасывания полей диалога/аргументов и извлечения `seq` (`npm test`).
- [x] 2.3 Покрыть E2E-тестами транзакционную ингестию в проекции: обогащение `department_id` и `run_grant` на `run.started`, идемпотентность при повторной доставке по `event_id` без двойного учёта токенов, обработка событий без новых опциональных полей, обновление `agent_watch` и `usage_daily`; проверка: `npm run test:e2e -- observability-ingest`.

## 3. Админ-API наблюдаемости, аудит и область видимости unit-head

- [x] 3.1 Объявить права `admin:runs:read` и `admin:runs:stop` и обновить `src/database/seeds/roles/typical-roles.ts` (добавить оба права роли `security-officer`, сохранить авто-выдачу `client-admin` и ограниченный набор `unit-head`); проверка: unit-тесты `roles-seed.service.spec.ts` (`npm test`) и `npm run seed:run`.
- [x] 3.2 Реализовать `ObservabilityService` и `ObservabilityController`: `GET /v1/admin/users/:id/{runs,usage,watches,space-summary}` (прокси агрегатной сводки Space с безопасным fallback `unavailable`), `GET /v1/admin/runs` (сверка живых статусов с `TemporalService`), `GET /v1/admin/runs/:runId` (заголовок, лента `agent_run_event`, дочерние запуски, инструменты из `run_permission_set`), `POST /v1/admin/runs/:runId/cancel` (обязательный `reason`, `cancelSignal`, `audit_record`), `GET /v1/admin/agents/:id/runs` и обновить Swagger-документацию маршрутов; проверка: E2E-тесты API (`npm run test:e2e -- observability-api`).
- [x] 3.3 Реализовать общую проверку поддерева `Department.ancestors` для вызывающих с `unit-head` без глобальных прав (`admin:runs:read`, `admin:audit:read`) в `ConsoleController` (`/v1/admin/users`, `/v1/admin/users/:id`) и `ObservabilityController` (`/v1/admin/users/:id/*`, `/v1/admin/runs/:runId`) с отказом `403` вне поддерева и пустой выборкой без департамента; проверка: E2E-тесты (`npm run test:e2e -- unit-head-scope`).
- [x] 3.4 Расширить `AuditController` и `AuditService` (`GET /v1/audit`) фильтрами `actor`, `action`, `from`, `to` (совместно с `subjectType`, `subjectId`, `page`, `limit`); проверка: E2E-тесты `GET /v1/audit` (`npm run test:e2e -- audit`).

## 4. Консоль администратора и конструктор агентов

- [x] 4.1 Добавить разделы «Активность» (`admin:runs:read`) и «Журнал аудита» (`admin:audit:read`) в `admin/components/console.tsx` с маршрутизацией `/activity` и `/audit`; проверка: Vitest (`npm --prefix admin test`) и Playwright-проверка бокового меню для `client-admin`, `security-officer` и `unit-head`.
- [x] 4.2 Добавить вкладку «Активность и расход» в карточку пользователя (`admin/components/sections/users.tsx`): сводка токенов за период по моделям, агрегатная сводка личного пространства, активные watches и таблица запусков с фильтрами; проверка: Playwright-тест карточки пользователя в `test/e2e/admin-console.e2e-spec.ts`.
- [x] 4.3 Реализовать экраны «Активность» (список запусков, фильтры, аудируемый «Стоп» с вводом причины), «Журнал аудита» (фильтры `actor`, `action`, `subjectType`, `subjectId`, даты) и компонент детального просмотра «Ход» (метаданная лента, дочерние запуски, выданные инструменты); проверка: Vitest и Playwright-тесты `admin-console`.
- [x] 4.4 Убрать `"journal"` из `HIDDEN` в `admin/components/builder/editor.tsx` и перевести компонент `Journal` (`admin/components/builder/sections.tsx`) на реальный запрос `GET /v1/admin/agents/:id/runs` с открытием просмотра «Ход» вместо фикстуры `PAYMENTS_RECON`; проверка: `npm --prefix admin test` и Playwright-тест вкладки «Журнал запусков» конструктора.

## 5. Итоговая верификация и сквозная проверка

- [x] 5.1 Прогнать полный набор статических и автоматических проверок (`npm run lint`, `npm test`, `npm run test:e2e`, линт/сборка/тесты `admin/`); проверка: все команды завершаются с кодом 0 без пропущенных сценариев.
- [x] 5.2 Выполнить сквозной прогон на стенде (`megabrain-core` + Redpanda + Temporal + `megabrain-cortex`): проследить запуск до карточки пользователя и «Активности», просмотреть ленту «Ход», остановить запущенный workflow и убедиться в появлении записи в «Журнале аудита»; проверка: лог прогона и подтверждение отсутствия текстов диалогов приложены к отчёту.
