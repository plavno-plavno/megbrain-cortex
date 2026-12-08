# Подготовка пользователя: контракт запуска workflow

Контракт cortex ↔ megabrain-core. Cortex — только клиент Temporal (`@temporalio/client`): запускает workflow и читает его статус. Код workflow и воркер — в megabrain-core (design core, решение 15). Константы и схема входа — в `@megabrain/contracts/cortex`. Поведение — спека `user-provisioning` (stage-1-first-launch).

| Что | Значение |
|---|---|
| Тип workflow | `provisionUserWorkflow` (`PROVISION_WORKFLOW`) |
| Очередь | `harness` (`PROVISION_TASK_QUEUE`; в cortex — `CORTEX_PROVISION_TASK_QUEUE`) |
| Namespace | клиент установки (`CORTEX_TEMPORAL_NAMESPACE`, по умолчанию `CORTEX_TENANT`) |
| Идентификатор | `provision/{tenant}/user:{id}` (`provisionWorkflowId`) |
| Вход | `ProvisionInput`: `{tenant, userId: "user:{id}", quotas?: {spaceBytes}}` |
| Шаги | activity `createUserSpace` (Space-сервис, квота объёма), затем `startHarness` (`harness/{tenant}/user:{id}`) |
| Результат | `{spaceCreated, harnessWorkflowId, harnessStarted}` |

## Запуск

- При заведении пользователя (первый вход через OIDC) cortex стартует workflow в фоне: вход его не ждёт, сбой Temporal на вход не влияет.
- Политики идентификатора: `USE_EXISTING` (идущая подготовка не дублируется — два одновременных первых входа дают один workflow) и `ALLOW_DUPLICATE` (после завершения или ошибки — повторный запуск администратором).
- Квоты — наибольшие среди ролей пользователя (`role.spaceQuotaBytes`).
- Без `CORTEX_TEMPORAL_ADDRESS` подготовка не запускается, статус — `unavailable`.

## Повторы и идемпотентность (сторона core)

Шаги повторяются по политике workflow (от 2 с, множитель 2, до 5 мин, 20 попыток): временная недоступность Space-сервиса или runtime не теряет подготовку. Оба шага идемпотентны: второе пространство и второй harness не создаются; повторная подготовка применяет квоту роли к существующему пространству.

## Статус

`GET /api/v1/me/provisioning` — свой; `GET /api/v1/users/{id}/provisioning` — администратору (право `admin:users:provisioning`). Ответ `{state, step?, message?, workflowId}`:

| `state` | Когда |
|---|---|
| `not_started` | workflow с этим идентификатором нет |
| `in_progress` | workflow идёт |
| `done` | завершён успешно |
| `error` | завершён с ошибкой; `step` — activity, на которой остановился (`createUserSpace` или `startHarness`) |
| `unavailable` | Temporal не настроен или недоступен |

Повторный запуск: `POST /api/v1/users/{id}/provisioning` (то же право) → `202`, запись в журнале аудита.

## Проверка

`test/e2e/provisioning.e2e-spec.ts` запускает настоящий `provisionUserWorkflow` воркером `megabrain-core/packages/worker/scripts/provision-test-worker.mjs` (заглушки activity) в namespace `cortex-test` локального Temporal.
