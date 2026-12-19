# Test Plan

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| **Backend Unit (Jest)** | Отсутствие `eager: true` в метаданных `User`/`Session`, однострочный `SessionService.findActiveMeta`, `userFromSessionToken` + `McpService.authenticate` без лишних запросов, кэш прав `(userId, pv)` и мгновенная инвалидация при росте `pv`, батчевый `UNNEST ... RETURNING` и `preloaded` в `QuotasService.recordUsage` + точечная инвалидация Redis, батчевый `ObservabilityIngestService.ingestBatch` (включая свёртку конфликтующих ключей, дубликаты, битые события) и промежуточные `heartbeat()` в `ObservabilityConsumer`, SQL-пагинация `console.controller.ts` (включая subtree `unit-head`) и `O(1)` батч-загрузка прав в `/admin/roles` и `/admin/databases` | Jest (`npm test`) | На каждый коммит / PR |
| **Admin UI & BFF Unit (Vitest)** | Single-flight блокировка и grace-кэш `refresh_token` в `admin/lib/server/session.ts` при 5 параллельных вызовах, потоковое проксирование `upstream.body` и таймаут `504` в `/api/[...path]/route.ts`, курируемая карта иконок и фоллбэки в `mcp-wizard.tsx`, ленивые импорты `console.tsx` и `role-access.tsx` | Vitest (`npm --prefix admin test`) | На каждый коммит / PR |
| **Build & Bundle Inspection** | Сборка backend (`nest build`) и production-сборка Admin Console (`next build`), проверка отсутствия `simple-icons` и `@codemirror` в стартовом клиентском чанке `console` и наличия `optimizePackageImports` | `npm run lint`, `npm run build`, `npm --prefix admin run lint`, `npm --prefix admin run build` | Перед завершением этапа и в CI |
| **Backend Integration / E2E** | Проверка реальных SQL-запросов `UNNEST ... RETURNING`, SQL-пагинации `QueryBuilder` и `effective_user_role` против PostgreSQL | Jest E2E / локальный PostgreSQL | В CI / перед релизом |

## Исполнители

- Разработчик этапа реализует и запускает все unit-тесты backend (`npm test`), Admin Console (`npm --prefix admin test`), проверки линта, сборки и анализа чанков `admin/.next/static/chunks/`; ревьюер проверяет соответствие всем строкам матрицы трассировки и числовым порогам приёмки.

## Матрица трассировки

### `cortex-runtime-throughput`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Устранение eager-каскадов User/Session и кэширование эффективных прав | 3 | Backend Unit (Jest), Backend Integration / E2E | 1.1, 1.2, 1.3 |
| Батчевое списание квот через UNNEST и точечная инвалидация Redis | 3 | Backend Unit (Jest), Backend Integration / E2E | 2.1, 2.2 |
| Батчевая запись наблюдаемости в Kafka-консьюмере с промежуточным heartbeat | 2 | Backend Unit (Jest) | 3.1, 3.2 |
| Серверная SQL-пагинация административных списков и устранение 2N+1 | 2 | Backend Unit (Jest), Backend Integration / E2E | 4.1, 4.2 |

### `admin-console-performance`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Ленивая загрузка разделов Admin Console, JsonEditor и замена полного импорта simple-icons | 3 | Admin UI & BFF Unit (Vitest), Build & Bundle Inspection | 5.1, 5.2 |
| Single-flight обновление refresh-токена и потоковое проксирование /api/[...path] | 3 | Admin UI & BFF Unit (Vitest) | 6.1, 6.2 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Открытие Admin Console в браузере и переключение между разделами + режимом JSON в карточке роли | Проверка отсутствия визуального скачка и плавной подгрузки динамических чанков | Вкладка Network в DevTools: чанки неактивных разделов и CodeMirror подгружаются только при переходе в соответствующий раздел/режим |
| Нагрузочная проверка параллельных запросов на границе истечения access-токена в живом браузере | Реальная работа браузерных `HttpOnly` cookies при одновременной загрузке виджетов | Открытие экрана с 4+ параллельными `/api/*` при `exp` < 30 с: ни один запрос не возвращает `401` |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Серия защищённых HTTP и MCP вызовов с последующим изменением роли пользователя | Cortex Backend | Нет каскадных `JOIN` на `User`/`Session`, права обслуживаются из кэша `(userId, pv)`, сразу после изменения роли (`pv + 1`) новые права вступают в силу |
| Интенсивный поток LLM-шагов с параллельными пользователями из разных отделов | Runtime → Cortex Backend → PostgreSQL/Redis | `recordUsage` выполняет 1 батчевый `UNNEST ... RETURNING` вместо 6–12 одиночных upsert, без повторного `SELECT` и без сброса кэша несвязанных отделов |
| Всплеск 150 событий `mb.agent.events` в Kafka | Redpanda → Cortex ObservabilityConsumer → PostgreSQL | Батч записывается за 3 транзакции по 50 событий с 3 вызовами `heartbeat()`, без дублей и без ребалансировки консьюмера |
| Параллельные запросы Admin Console при истечении access-токена | Cortex Admin BFF → Cortex Backend | Ровно 1 `POST /oauth/token`, все запросы завершаются `200`, ответ проксируется потоком без `arrayBuffer()` |

## Критерии приёмки

- `npm run lint`, `npm run build`, `npm test`, `npm --prefix admin run lint`, `npm --prefix admin test`, `npm --prefix admin run build` завершаются с кодом `0` и `100%` зелёных тестов.
- Число `eager: true` связей в `User` и `Session` равно `0`.
- `QuotasService.recordUsage` выполняет ровно `1` запрос `UNNEST` на `quota_usage_window` независимо от глубины дерева департаментов и `0` повторных чтений `quota_usage_window` внутри `evaluateUserInternal` при передаче `preloaded`; при списании не вызывается глобальный `INCR mb:quota:gen` для несвязанных отделов.
- `ObservabilityIngestService.ingestBatch` на 120 событий открывает не более `3` транзакций (`chunkSize = 50`) и вызывает `heartbeat()` на каждый обработанный чанк.
- `GET /admin/roles` и `GET /admin/databases` при `N = 50` ролей выполняют константное (`<= 5`, `O(1)`) число SQL-запросов вместо `2N + 1`.
- Стартовый клиентский бандл `admin/` не содержит полного пакета `simple-icons` и не включает `@codemirror/*` при открытии визуального режима.
- При `5` одновременных запросах к `/api/[...path]` с истекающим токеном выполняется ровно `1` вызов `/oauth/token` (`grant_type: refresh_token`).
- Инвариант двухконтурной приватности сохранён: ни один кэш, батч или прокси Cortex не хранит и не возвращает тексты документов, чанки или векторы.

## Данные и стенды

- Изолированные Jest-моки `DataSource`/`EntityManager`, Redis (`ioredis` mock) и Kafka `eachBatch` payload для unit-тестов backend.
- Vitest с моками `fetch`, `ReadableStream` и `NextRequest` для тестов BFF-прокси и компонентов Admin Console.
- Локальный/CI PostgreSQL для проверки синтаксиса `UNNEST ... ON CONFLICT DO UPDATE ... RETURNING` и SQL-пагинации `QueryBuilder`.
