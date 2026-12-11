# Test Plan: `generic-page-agent` (`megabrain-cortex`)

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| Unit (cortex) | Валидация путей `dataSources`, расчёт `clientFacing` и автоподключения `page.create@1`, контролируемое исключение `narrowToParent` и расчёт суженного набора `page-builder` (ровно 7 `page.*@1`, без `space.save_artifact@1`, `page.create@1`, `fs.*`, `mcp:*`, `web.fetch`), `PlatformAgentsBootstrapService` (с `MemoryBlobStore` и `DisabledBlobStore`), контракт эталонного токена `capability-token-doc.spec.ts` | Jest, без БД | Каждый коммит (`npm test`) |
| E2E API и БД (cortex) | Миграция `up`/`down`, триггер БД `agent_system_no_delete`, идемпотентный сид 8 инструментов `page.*@1`, bootstrap `page-builder` и выпуск новой версии релиза с сохранением `stopped`, матрица `403 system_agent_immutable` / `403 platform_tool_immutable` / `422 platform_tool_protected` (включая CI, Builder, MCP, Space), полный цикл `run-authorization` (`authorize`, `renew`, `upgrade`), `emergency-shutdown`, Tier-1 телеметрия `page-builder`, doc-тесты контрактов | Jest + supertest, тестовая БД Postgres | Каждый коммит (`npm run test:e2e`) |
| Unit и сборка (консоль) | Компоненты отображения бейджей системного агента и заблокированных платформенных инструментов, `PlatformAgentView`, проверка словарей `i18n.test.ts`, проверка типов и сборка `admin/` | Vitest + Next.js typecheck/build | Каждый коммит (`npm --prefix admin test && npm --prefix admin run build`) |
| E2E консоли | Раздел «Агенты» (бейдж «Системный агент платформы», скрытие удаления/публикации, доступность телеметрии и экстренной остановки), раздел «Инструменты» (бейджи «Предоставлен платформой» и «Только системный агент», блокировка класса риска и ролей), Agent Builder (просмотр `page-builder` только для чтения, заблокированный `page.create@1` и отсутствие `systemOnly`-инструментов у пользовательских агентов) | Playwright (`test/e2e/admin-console.e2e-spec.ts`), собранный `admin/` | Каждый коммит / перед PR |
| Сквозной на стенде | Интеграция `megabrain-cortex` ↔ `megabrain-core` ↔ `megabrain-client`: автоподключение `page.create@1` в клиентском диалоге и Space, делегированный запуск `page-builder` в песочнице с суженным токеном, экстренная остановка через `mb.cortex.events` | Стенд `megabrain-core/infra/stand` + `megabrain-client` | При приёмке |

## Исполнители

- Автотесты (unit, E2E API, Vitest, Playwright) пишет и запускает разработчик изменения; имена тестов соответствуют названиям сценариев в спеках.
- Сквозную проверку на стенде с `megabrain-core` и `megabrain-client` выполняет разработчик; приёмку подписывает владелец продукта.

## Матрица трассировки

### agent-catalog

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Агент и его версии | 3 | E2E API и БД | 1.1, 2.1, 2.2 |
| Единая валидация спеки | 6 | Unit (cortex), E2E API и БД | 1.2, 2.2 |
| Список доступных агентов | 3 | E2E API и БД | 2.2, 3.2 |
| Системный агент платформы page-builder | 3 | Unit (cortex), E2E API и БД | 2.1, 3.2 |
| Защита системного агента от изменений и удаления | 4 | E2E API и БД | 1.1, 2.2 |

### tool-registry

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Запись встроенного инструмента | 3 | E2E API и БД | 1.1, 1.2 |
| Класс риска инструмента | 3 | E2E API и БД | 1.2 |
| Право на встроенный инструмент | 2 | Unit (cortex), E2E API и БД | 1.2, 3.1, 3.2 |
| Платформенный инструмент делегирования page.create | 2 | E2E API и БД | 1.1, 1.2 |
| Системные низкоуровневые инструменты page.* | 2 | E2E API и БД | 1.1, 1.2, 4.1 |

### run-authorization

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Содержимое токена полномочий | 3 | Unit (cortex), E2E API и БД | 3.1, 3.2 |
| Автоподключение page.create для клиентских запусков | 4 | Unit (cortex), E2E API и БД | 3.1, 3.2 |
| Валидация делегированного запуска page-builder | 5 | Unit (cortex), E2E API и БД | 3.1, 3.2 |
| Суженный набор прав и доступа для page-builder | 3 | Unit (cortex), E2E API и БД | 3.1, 3.2 |

### emergency-shutdown

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Экстренная остановка системного агента page-builder | 3 | E2E API и БД | 2.1, 3.1, 3.2 |

### admin-console

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Раздел «Агенты» | 3 | Unit и сборка (консоль), E2E консоли | 4.1, 4.2 |
| Раздел «Инструменты и подключения» | 4 | Unit и сборка (консоль), E2E консоли | 4.1, 4.2 |
| Системный агент и платформенные инструменты в конструкторе | 2 | Unit и сборка (консоль), E2E консоли | 4.1, 4.2 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Визуальная читаемость бейджей «Системный агент платформы», «Предоставлен платформой», «Только системный агент» и экрана просмотра `page-builder` с 7 навыками в светлой/тёмной теме | Оценка типографики, контрастности и композиции экрана не формализуется полностью в DOM-проверках | Просмотр разделов «Агенты», «Инструменты» и `/agents/page-builder/edit` в браузере на стенде при приёмке |
| Читаемость и полнота раздела 6.6 в `docs/concept/megabrain-cortex-concept.md` | Смысловая согласованность концептуальной документации | Ревью диффа концепта и контрактных документов при приёмке |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Делегирование генерации HTML-страницы из клиентского чата и Space | `megabrain-cortex`, `megabrain-core`, `megabrain-client` | Клиентский запуск (harness / агент каталога / Space-тред) получает токен с `page.create@1` и `can_run_agents: ["page-builder"]`; вызов `page.create` авторизует дочерний запуск `page-builder` с суженным токеном (ровно 7 `page.*@1` без пересечения с инструментами родителя, `space_access` read-only на переданные `dataSources`, write-only в `artifacts/page-builder/{runId}/`, `space_role = "agent"` в Space); в карточке `page-builder` и в трассе родителя в консоли видна Tier-1 телеметрия без содержимого HTML |
| Экстренная остановка `page-builder` во время работы | `megabrain-cortex`, `megabrain-core`, Redpanda | Офицер безопасности нажимает «Остановить» в карточке `page-builder` и подтверждает причину → статус `stopped`, событие `agent.stopped` в `mb.cortex.events`, новые и продлеваемые запуски `page-builder` получают `403 agent_stopped`, продлённые токены клиентских запусков теряют `page.create@1`; после «Включить» делегирование восстанавливается |
| Попытка обхода защиты системного агента и платформенных инструментов | `megabrain-cortex` (REST API, CI API, Builder, MCP, Postgres) | Попытки удалить, переименовать, создать черновик, перевести в конструктор, опубликовать, откатить `page-builder`, сменить класс риска `page.*` или запретить `page.create@1` в политике отклоняются с `403`/`422`; прямой SQL `DELETE` строки `page-builder` отклоняется триггером БД |

## Критерии приёмки

- Все 58 сценариев по 18 требованиям из 5 дельта-спек (`agent-catalog`, `tool-registry`, `run-authorization`, `emergency-shutdown`, `admin-console`) покрыты автотестами (100% покрытие матрицы трассировки) и проходят без пропусков.
- 0 регрессий в существующих тестах `megabrain-cortex` (включая `capability-token-doc.spec.ts`, `agent-catalog-doc.e2e-spec.ts`, `tool-registration-doc.e2e-spec.ts`, `runs.e2e-spec.ts`, `run-authorization-spaces.e2e-spec.ts`, `agent-builder.e2e-spec.ts`, `shutdown.e2e-spec.ts`, `observability-*.e2e-spec.ts`).
- `npm run lint`, `npm test`, `npm run test:e2e`, `npm --prefix admin test`, `npm --prefix admin run build` завершаются с кодом 0.
- Ни один не-клиентский запуск (`clientFacing = false` / watch / headless) и сам `page-builder` не получают `page.create@1`; ни один дочерний токен `page-builder` не содержит `page.create@1`, `fs.*`/`device`, `mcp:*` или `web.fetch`.
- Концепт `docs/concept/megabrain-cortex-concept.md` и контрактные документы `docs/contracts/{agent-catalog,tool-registration,capability-token}.md` обновлены и проверены doc-тестами.

## Данные и стенды

- Тестовые пользователи с ролями `employee`, `agent-author`, `client-admin`, `security-officer`, `superuser`.
- Технические учётки `internal:runtime`, `internal:tools`, `internal:agents:upload`.
- Тестовые пользовательские агенты (`sales-report`, `harness`, Space-агент), тестовое MCP-подключение (`mcp:erp/stock.get`), локальный инструмент `fs.read@1` (`queue = device`) и тестовый Space `spc_page_test` с `editor` и `viewer`.
- Платформенный бандл `page-builder` (инструкции + 7 просмотровых навыков MIT) и тестовый `MemoryBlobStore` (плюс отдельная проверка поведения при `DisabledBlobStore`).
- Тестовая БД Postgres из `test/setup/global-setup.ts`, локальный `admin/` Next.js build для Playwright, и общий стенд `megabrain-core/infra/stand` для сквозной приёмки.
