# Test Plan

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| Unit (cortex) | Валидация событий `space.*`, правила ростера и последнего владельца, расчёт пересечения инструментов `User ∩ Agent ∩ SpaceConnection` и исключение `fs.*` / `device`, сиды ролей | Jest, без БД | Каждый коммит (`npm test`) |
| E2E API (cortex) | Сущности и миграция Space, `/v1/spaces/*`, `/v1/admin/spaces/*`, `/internal/v1/spaces/*` (включая ES256 `spaceToken`), outbox `mb.cortex.events`, offboarding в `ShutdownService`, все сценарии `RunsService` (`authorize`/`renew`/`upgrade`) | Jest + supertest, тестовая БД Postgres | Каждый коммит (`npm run test:e2e`) |
| Unit и сборка (консоль) | Компоненты фильтрации и карточки Space, проверка типов и сборка `admin/` | Vitest + Next.js typecheck/build | Каждый коммит (`npm --prefix admin test`) |
| E2E консоли | Раздел «Пространства»: просмотр, фильтр `orphaned`/`archived`, передача владельца, архивирование, ролевая доступность (`client-admin`, `security-officer`) | Playwright (`test/e2e/admin-console.e2e-spec.ts`), собранный `admin/` | Каждый коммит / перед PR |
| Сквозной на стенде | Интеграция `megabrain-cortex` с `megabrain-core` (Gateway, `SpaceThreadWorkflow`, `@megabrain/space`, Redpanda `mb.cortex.events`) | Стенд `megabrain-core/infra/stand` | При приёмке |

## Исполнители

- Автотесты (unit, E2E API, Vitest, Playwright) пишет и запускает разработчик изменения.
- Сквозной прогон на стенде проводит разработчик; владелец продукта подписывает приёмку.

## Матрица трассировки

### collaborative-spaces

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Создание и архивирование Space | 3 | E2E API | 1.1, 1.2, 2.1, 2.2 |
| Управление участниками и ролями Space | 3 | Unit (cortex), E2E API | 2.1, 2.2 |
| Курируемый ростер агентов и подключений Space | 3 | Unit (cortex), E2E API | 2.1, 2.2 |
| Клиентский API пространств для участников | 2 | E2E API | 2.2 |
| Внутренние API Space для runtime и Gateway | 3 | E2E API | 2.3 |
| События Space в mb.cortex.events | 1 | Unit (cortex), E2E API | 1.2, 2.1 |
| Передача владения при отключении владельца | 2 | E2E API | 2.4 |

### run-authorization

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Расчёт прав запуска | 5 | Unit (cortex), E2E API | 3.1, 3.2 |
| Выдача токена полномочий при старте запуска | 7 | E2E API | 1.1, 3.1, 3.2 |
| Содержимое токена полномочий | 3 | E2E API | 3.1, 3.2 |
| Продление с пересчётом прав | 5 | E2E API | 3.1, 3.2 |

### admin-console

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Раздел «Пространства» | 2 | Unit (консоль), E2E консоли | 2.2, 4.1 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Визуальная проверка карточки Space и подтверждения архивирования/передачи владения в консоли | Оценка читаемости и ясности предупреждения для администратора | Просмотр в браузере на стенде при приёмке |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Сквозная авторизация запуска в Space «Q4 Launch: Romashka» | `megabrain-cortex`, `megabrain-core` (Gateway, `SpaceThreadWorkflow`), Redpanda | Создан Space, добавлены `editor` и `viewer`, прикреплены `sales-report` и `erp` (`allowedTools`); `POST /internal/v1/runs` выдаёт `editor` токен с `space_id` без `fs.*` и только с разрешёнными инструментами, отказывает `viewer`, а удаление участника доставляет `space.member_removed` в `mb.cortex.events` |
| Увольнение владельца Space | `megabrain-cortex` | Отключение владельца через `ShutdownService.disableUser` переводит владение на активного `unit-head` выше по `Department.ancestors` (либо помечает Space `orphaned = true`, после чего администратор передаёт его в «Пространствах») |

## Критерии приёмки

- Все 39 сценариев из трёх спек (`collaborative-spaces`, `run-authorization`, `admin-console`) покрыты автотестами и проходят без пропусков.
- Все существующие сценарии `run-authorization` (запуски без `spaceId`) проходят без регрессий.
- `npm run lint`, `npm test`, `npm run test:e2e`, тесты и сборка `admin/` завершаются без ошибок.
- В Space-запуске локальные инструменты `fs.*` / очереди `device` гарантированно исключаются из `CapabilityTokenClaims` даже если разрешены ролью и спекой агента.
- Сквозной сценарий на стенде выполнен, вывод приложен.

## Данные и стенды

- Тестовые пользователи с ролями `employee`, `unit-head`, `client-admin`, `security-officer`, дерево департаментов из 2 уровней для проверки передачи владения при отключении.
- Тестовые агенты (`sales-report`, `order-desk`, неопубликованный черновик и остановленный агент), тестовые подключения через `test/utils/test-mcp-server.ts` (`erp`, `sales`) и встроенный инструмент `fs.read@1` на очереди `device`.
- Техническая учётка `internal:runtime` для `/internal/v1/spaces/*` и `/internal/v1/runs/*`; для сквозной проверки — стенд `megabrain-core/infra/stand`.
