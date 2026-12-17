# Test Plan

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| Модульные (Jest unit) | `PLATFORM_CONTEXT_TOOLS` (6 инструментов включая `context.query@1`), JSON Schema входа/выхода, защита `403 platform_tool_immutable` / `422 platform_tool_protected`, `up`/`down` миграции `SpaceContextStage4Tools`, автоподключение `context.query@1` в `RunsService.compute` (`approval: 'never'`, изоляция фоновых запусков и `page-builder`), `listOpenDatabases()` (без секретов, корректные `tablesTool`/`sqlTool`/`spaceIds`) и публикация `connection.catalog_changed` | Jest (`pnpm test`), Node 24 | Каждый коммит / CI |
| Статический анализ и сборка | Линтер и компиляция NestJS | `pnpm lint && pnpm build` | Каждый коммит / CI |

## Исполнители

- Разработка и автотесты: агент / разработчик `megabrain-cortex`.
- Приёмка: владелец проекта по результатам `pnpm lint`, `pnpm build` и `pnpm test`.

## Матрица трассировки

### tool-registry

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Платформенный инструмент `context.query@1` в очереди `docs` | 2 | Модульные (Jest) | 1.1, 1.2, 3.1 |

### connection-registry

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Служебный список метаданных БД для интроспекции каталога и событие `connection.catalog_changed` | 2 | Модульные (Jest) | 2.1, 2.2, 3.1 |

## Критерии приёмки

- 100% сценариев из delta-спек покрыты Jest unit-тестами.
- `pnpm lint`, `pnpm build` и `pnpm test` завершаются с нулевым кодом выхода и 100% прохождением всех test suites без регрессий.
