# Test Plan: space-context-stage-2 (megabrain-cortex)

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| **Unit-тесты backend** | Актуальность `CONTEXT_SEARCH_INPUT_SCHEMA` (`modalities` enum из 7 значений, `maxItems: 7`), корректность SQL и обратимости миграции `1797600000000-SpaceContextSearchModalities.ts`, сохранение флагов платформенного инструмента | Jest (`src/modules/tools/tools.service.spec.ts`) | Каждый коммит, PR, CI |
| **Сборка и линтинг** | Компиляция TypeScript (включая миграцию) и ESLint без предупреждений | `pnpm lint && pnpm build` | Каждый коммит, PR, CI |

## Исполнители

- **Разработка и автотесты:** инженерная команда / AI-агент на этапе `openspec apply`.
- **Верификация и приёмка:** прогон `pnpm lint`, `pnpm build`, `pnpm test` + `openspec verify`.

## Матрица трассировки

### tool-registry

| Требование | Сценариев | Уровень | Задачи |
|---|---:|---|---|
| Синхронизация модальностей в JSON Schema `context.search@1` | 2 | Unit | 1.1, 1.2, 1.3 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| _(Нет ручных проверок: оба сценария полностью покрываются unit-тестами и сборкой.)_ | — | — |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Запуск агента в Space и фильтрация `context.search@1` по `modalities: ["ocr", "vision"]` и `["summary"]` | `megabrain-cortex` + `megabrain-core` | Модель получает корректную JSON Schema `context.search@1` от Cortex и успешно фильтрует результаты поиска в Space |

## Критерии приёмки

- 100% сценариев `specs/tool-registry/spec.md` покрыты unit-тестами.
- `pnpm lint`, `pnpm build` и все тесты backend (`pnpm test`) проходят с **0 ошибок**.

## Данные и стенды

- **Мок `QueryRunner`:** проверка `up()` и `down()` миграции `1797600000000-SpaceContextSearchModalities.ts` в `tools.service.spec.ts` без внешней БД.
