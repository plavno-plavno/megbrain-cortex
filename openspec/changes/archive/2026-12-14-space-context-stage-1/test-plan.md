# Test Plan: Контекст и векторный поиск — Этап 1 (`megabrain-cortex`)

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| **Модульные тесты (unit)** | Логику `LlmService` (пресеты, `local`, `connection`, `probe`, `generation`, аудит/outbox), защиту платформенных инструментов `context.*@1`, `RunsService` (`dept_ancestors`, автоподключение `context.*@1`, запрет для `page-builder`), React-компонент `<EmbeddingSettings />`. | Jest (`npm test` в `megabrain-cortex`), Vitest (`admin/`), моки Vault/HTTP/DataSource. | Каждый коммит, CI. |
| **Интеграционные тесты API** | Реальные эндпоинты `/api/v1/admin/settings/llm/embedding*`, `/internal/v1/llm-connections/embedding`, `/api/v1/tools`, `/api/v1/policy`, `/internal/v1/runs`, миграцию `SpaceContextTools`, транзакционность `SystemSetting` + `audit_record` + `outbox_event`. | Jest + локальный PostgreSQL 17 + stub HTTP embedding-сервер + stub Vault. | CI, перед релизом. |
| **UI E2E (админ-консоль)** | Настройку пресета, локального URL, `probe` с показом размерности, `<Confirm>` при смене модели и режим read-only в `/settings/llm`. | Playwright (`admin/`), мок/стенд Cortex API. | CI, перед релизом. |

## Исполнители

- Разработка и запуск модульных, интеграционных и Playwright-тестов — команда/агент реализации change `space-context-stage-1`.
- Финальная приёмка — владелец продукта после зелёного прогона CI и ручной проверки на стенде.

## Матрица трассировки

### embedding-model-settings

| Требование | Сценариев | Уровень | Задачи |
|---|---:|---|---|
| Режимы настройки модели эмбеддингов | 4 | unit, integration | 2.1, 2.4 |
| Изоляция секрета модели эмбеддингов | 3 | unit, integration | 2.1, 2.2, 2.4 |
| Проверка подключения эмбеддингов и автоопределение размерности (Probe) | 4 | unit, integration | 2.2, 2.4 |
| Поколение модели (`generation`), аудит и уведомление runtime | 3 | unit, integration | 2.1, 2.3, 2.4 |
| Внутренний API конфигурации эмбеддингов для runtime | 2 | unit, integration | 2.3, 2.4 |

### tool-registry

| Требование | Сценариев | Уровень | Задачи |
|---|---:|---|---|
| Платформенные инструменты контекста (`context.*@1`) | 4 | unit, integration | 3.1, 3.2, 3.3 |

### run-authorization

| Требование | Сценариев | Уровень | Задачи |
|---|---:|---|---|
| Автоподключение инструментов контекста для клиентских запусков | 3 | unit, integration | 4.1, 4.3 |
| Передача цепочки департаментов (`dept_ancestors`) в токене полномочий | 2 | unit, integration | 4.2, 4.3 |

### admin-console

| Требование | Сценариев | Уровень | Задачи |
|---|---:|---|---|
| Карточка «Модель эмбеддингов» в разделе `/settings/llm` | 4 | unit (Vitest), E2E (Playwright) | 5.1, 5.2, 5.3 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Реальный `probe` против внешнего API (OpenAI / OpenRouter) или корпоративного локального TEI/vLLM | В CI нет внешних ключей и доступа в интернет (air-gap) | На стенде открыть `/settings/llm`, ввести реальный токен пресета или локальный URL, нажать «Проверить» и убедиться в определении размерности и отсутствии ключа в сетевых ответах `GET`. |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Подключение эмбеддингов в Cortex и индексация документа в Space | `megabrain-cortex` (`admin` + API), `megabrain-core` (`worker` + `space`), `megabrain-client` | После сохранения `llm.embedding_model` в `/settings/llm` приходит событие `llm.embedding_model_changed`, `megabrain-core` индексирует PDF в `mb_context.context_chunks` с определённой размерностью, а агент в чате отвечает с цитатой. |
| Смена модели эмбеддингов без простоя поиска | `megabrain-cortex`, `megabrain-core` | Подтверждение в `<Confirm>` поднимает `generation` с 1 до 2; поиск в `megabrain-core` продолжает работать на поколении 1 до завершения фоновой переиндексации поколения 2. |

## Критерии приёмки

- Все 29 сценариев из 4 спецификаций покрыты проходящими автоматическими тестами (100% зелёных unit/integration/UI тестов, 0 пропущенных).
- Миграция `SpaceContextTools` идемпотентна (`up` → повторный `up` → `down` → `up` без ошибок).
- В ответах `GET /api/v1/admin/settings/llm/embedding`, `GET /internal/v1/llm-connections/embedding` и в таблице `system_setting` отсутствуют значения API-ключей.
- Сборка `npm run build` и `admin` (`npm run build`) проходят без ошибок TypeScript и lint.

## Данные и стенды

- Локальный стенд `megabrain-core/infra/stand/` (PostgreSQL 17, OpenBao, Redpanda) + локальный HTTP-мок OpenAI `/v1/embeddings` (возвращает детерминированный вектор заданной длины `1024` / `1536` / `3072` для модульных и интеграционных тестов).
