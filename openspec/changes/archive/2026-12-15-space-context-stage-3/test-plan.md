# Test Plan

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| Модульные (Jest unit) | Схемы `PLATFORM_CONTEXT_TOOLS` (`context.save@1`, `context.share@1`, поле `contextIds` в `context.search@1`), защиту `platform_tool_immutable` / `platform_tool_protected`, идемпотентность и откат миграции `SpaceContextStage3Tools`, `autoAttachApproval` и `RunsService.compute` (`approval: 'always'` для `context.save@1`/`context.share@1`, запрет ослабления из `AgentSpec`, изоляцию фоновых запусков и `page-builder`) | Jest (`pnpm test`), моки TypeORM `QueryRunner` / `EntityManager` | Каждый коммит / CI |
| Статический анализ и сборка | Типизация NestJS + `@megabrain/contracts/cortex`, линт ESLint, сборка `nest build` | `pnpm lint`, `pnpm build` | Каждый коммит / CI |

## Исполнители

- Разработка и автотесты: агент / разработчик `megabrain-cortex`.
- Приёмка: владелец проекта по результатам CI (`pnpm lint`, `pnpm build`, `pnpm test`).

## Матрица трассировки

### tool-registry

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Платформенные инструменты `context.save@1`, `context.share@1` и фильтр `contextIds` в `context.search@1` | 3 | Модульные (Jest) | 1.1, 1.2, 3.1 |

### run-authorization

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Политика согласования для автоподключаемых write-инструментов контекста (`context.save@1`, `context.share@1`) | 3 | Модульные (Jest) | 2.1, 3.1 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Применение и откат миграции `SpaceContextStage3Tools` на живой PostgreSQL БД Cortex | Локальный стенд БД запускается отдельно от unit CI | Запуск `pnpm migration:run` и `pnpm migration:revert` при поднятой БД стенда |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Авторизация клиентского запуска и попытка агента вызвать `context.share@1` | `megabrain-cortex` + `megabrain-core` + `megabrain-client` | Cortex выдаёт capability-токен с `context.share@1 { risk: "write", approval: "always" }`, runtime ставит ход на паузу и клиент показывает окно согласования `/approval` |

## Критерии приёмки

- 100% сценариев из `specs/tool-registry/spec.md` и `specs/run-authorization/spec.md` покрыты Jest-тестами.
- `pnpm lint` — 0 ошибок.
- `pnpm build` — успешная сборка без ошибок TypeScript.
- `pnpm test` — 100% прохождение всех test suites без регрессий.

## Данные и стенды

- Фикстуры: mock `QueryRunner` для проверки SQL `up`/`down` миграции `SpaceContextStage3Tools`, тестовые `AgentSpec` (в том числе пытающиеся задать `approval: 'never'` для `context.share@1`), клиентские (`clientFacing = true`), фоновые (`clientFacing = false`) и `page-builder` запуски.
