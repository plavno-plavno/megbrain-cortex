# Test Plan

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| **Backend Unit (Jest)** | `databaseConfig` (radix-10, валидация, дефолты), `TypeOrmConfigService` (`extra.max`, `idleTimeoutMillis`, `connectionTimeoutMillis`, `ssl`), идемпотентность `up`/`down` `1798000000000-PerformanceIndexes.ts`, батчевая очистка `outbox_event` и `quota_usage_entry`, ранний возврат `ToolsService.check([])`/`ConnectionsService.check([])`, однозапросные предки и отсутствие дублирующихся чтений в `RunsService`, кэш `KeyObject`/PEM и ротация в `KeysService`, кэш `Intl.DateTimeFormat` + DST в `quota-calc.ts`, границы `topN`/`batchSize` в `LlmService` | Jest (`npm test`) | На каждый коммит / PR |
| **Admin UI Unit (Vitest)** | Стабильность `useList`/`useOne` при смене `t` и отмена через `AbortController`, `useDebouncedValue(250ms)`, остановка и пробуждение RAF в `useSmoothScroll`, канонические `IndexStatus` (`indexing`/`failed`) в `contexts.test.ts` | Vitest (`npm --prefix admin test`) | На каждый коммит / PR |
| **Lint & Build** | Проверка типов, ESLint и полная сборка backend (`nest build`) и Admin Console (`next build`) | `npm run lint`, `npm run build`, `npm --prefix admin run lint`, `npm --prefix admin run build` | Перед завершением этапа и в CI |
| **PostgreSQL Migration Verification** | Прогон `up → down → up` миграции `1798000000000-PerformanceIndexes.ts` и проверка `pg_indexes` / планов `EXPLAIN` на локальном/CI Postgres | TypeORM CLI + PostgreSQL | В CI / перед релизом |

## Исполнители

- Разработчик этапа пишет и запускает все unit-тесты backend (`npm test`), unit-тесты Admin Console (`npm --prefix admin test`), проверки линта и сборки; ревьюер подтверждает выполнение матрицы трассировки и критериев приёмки перед архивацией.

## Матрица трассировки

### `cortex-db-reliability`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Корректный разбор DATABASE_MAX_CONNECTIONS и передача extra.max в TypeORM | 2 | Backend Unit (Jest) | 1.1 |
| Индексы горячих таблиц Cortex и очистка outbox_event и quota_usage_entry | 2 | Backend Unit (Jest), PostgreSQL Migration Verification | 1.2, 1.3 |

### `run-authorization`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Ранний возврат при пустых refs, однозапросные предки департамента и кэш ключей | 3 | Backend Unit (Jest) | 2.1, 2.2, 2.3 |

### `token-quotas`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Кэширование Intl.DateTimeFormat по таймзоне в quota-calc | 2 | Backend Unit (Jest) | 3.1 |

### `admin-console`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Стабильный useList без двойных запросов, debounce фильтров и остановка холостого RAF | 3 | Admin UI Unit (Vitest) | 4.1, 4.2, 4.3 |

### `context-governance`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Выравнивание IndexStatus и границ конфигов эмбеддингов и реранкера с контрактами | 2 | Backend Unit (Jest), Admin UI Unit (Vitest) | 5.1, 5.2 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Профиль DevTools Performance в Admin Console в состоянии покоя (0 вызовов `requestAnimationFrame` через 1 с после остановки скролла) | Реальная плавность инерции Lenis и отсутствие холостых композиторных кадров в Chromium | Запись 5 с профиля Performance на открытой странице списков после остановки прокрутки |
| Быстрый ввод в фильтр `agent-telemetry.tsx` в браузере (вкладка Network) | Визуальная проверка отсутствия мигания таблицы и одного итогового сетевого запроса | Ввод слова из 10 букв подряд с проверкой `1` завершённого запроса и отмены промежуточных |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Авторизация запуска агента без MCP-инструментов для пользователя из вложенного департамента | Cortex Backend | 0 запросов к `connection_tool`, 1 SQL-запрос для `dept_ancestors`, по 1 чтению `AgentVersion`/`permissionsOfUser`/`tenantPolicy`, валидный подписанный JWT с кэшированным ключом |
| Многократное списание квот в таймзоне с DST (`America/New_York`) и последующая очистка устаревших записей | Cortex Backend → PostgreSQL | 1 аллокация `Intl.DateTimeFormat` на таймзону, точные границы недели, батчевая очистка удаляет только записи старше окна хранения |
| Открытие `/contexts` и настройка `/settings/llm` в Admin Console | Cortex Admin → Cortex Backend | Бейджи `"indexing"` и `"failed"` отображаются корректно без контента документов; `topN <= 50` и `batchSize <= 512` (default `64`) валидируются согласованно с `@megabrain/contracts`; смена языка не вызывает двойной загрузки списков |

## Критерии приёмки

- 100% unit-тестов backend (`npm test`) и Admin Console (`npm --prefix admin test`) проходят с кодом `0`.
- `npm run lint`, `npm run build`, `npm --prefix admin run lint`, `npm --prefix admin run build` завершаются с `0` ошибок.
- `databaseConfig()` разбирает `"40"` как `40`, а `TypeOrmConfigService` передаёт `extra.max`, `extra.idleTimeoutMillis > 0` и `extra.connectionTimeoutMillis > 0`.
- Миграция `1798000000000-PerformanceIndexes.ts` создаёт все `7` целевых индексов и проходит `up → down → up` без ошибок.
- `ToolsService.check([])` и `ConnectionsService.check([])` делают ровно `0` обращений к БД; повторный `resolveWeeklyWindow` для одной таймзоны вызывает `Intl.DateTimeFormat` не более `1` раза; смена `t` в `useList`/`useOne` инициирует `0` дополнительных HTTP-запросов.
- В состоянии покоя `useSmoothScroll` выполняет `0` вызовов `requestAnimationFrame`.
- Ни один ответ Cortex и экран Admin Console не хранит и не возвращает текст документов, чанки, сниппеты или векторы.

## Данные и стенды

- Изолированные Jest-моки `DataSource`/`EntityManager`, `ConfigService` и `VaultKv` для backend unit-тестов.
- Vitest с моками `fetch`, `AbortController`, `vi.useFakeTimers()` и `requestAnimationFrame` для тестов Admin Console.
- Локальный/CI PostgreSQL с прогоном миграций TypeORM для проверки `1798000000000-PerformanceIndexes.ts`.
