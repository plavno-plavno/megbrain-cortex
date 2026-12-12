# Test Plan

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| Unit | Чистая логика `SpacesService`, схемы событий Tier-1 (`event-schema.spec.ts`) | Jest (`npm test`) | Каждый коммит / CI |
| E2E (API + Postgres) | `GET /internal/v1/users/:userId/spaces` с реальной БД `cortex_test`, поля `slug`/`description`, изоляция чужих Spaces, статусы `active`/`archived` | Jest E2E + Supertest + Postgres (`test/e2e/spaces-internal.e2e-spec.ts`) | CI / релиз |

## Исполнители

- Разработка и автотесты: команда бэкенда `megabrain-cortex`.
- Сквозная приёмка с `megabrain-core` и `megabrain-client`: разработчик + владелец продукта.

## Матрица трассировки

### workspace-search-metadata

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Метаданные Spaces для глобального поиска runtime | 2 | E2E (API + Postgres) | 1.1, 1.2 |
| Граница двухуровневой приватности глобального поиска | 1 | Unit + E2E | 1.2, 1.3 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| (нет — все сценарии полностью покрыты автотестами) | — | — |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| E2E-SEARCH-SPACE: Поиск по описанию/slug Space и отзыв при исключении участника | `megabrain-cortex` + `megabrain-core` + `megabrain-client` | Пользователь находит Space по слову из `description`/`slug`; после удаления участника из Space в Cortex повторный поиск возвращает 0 совпадений |

## Критерии приёмки

- 100% сценариев `workspace-search-metadata` покрыты автотестами.
- `npx tsc --noEmit`, `npm run lint`, `npm test`, `test/e2e/spaces-internal.e2e-spec.ts` завершаются с кодом `0`.
- `openspec validate workspace-search --strict` проходит без ошибок и предупреждений.

## Данные и стенды

- Локальный Postgres `cortex_test` (порт `15432`) с миграциями TypeORM (`src/database/migrations/`).
- Тестовые пользователи, технический аккаунт `internal:runtime` и фикстуры Spaces в `test/e2e/spaces-internal.e2e-spec.ts`.
