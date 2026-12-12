# Test Plan: `docx-editor` (`megabrain-cortex`)

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| Unit (cortex) | Состав и JSON Schema дескрипторы `PLATFORM_DOC_TOOLS` (`doc.create@1`, `doc.read@1`, `doc.edit@1`), `ToolsService.listAutoAttach('client-facing')`, `403 platform_tool_immutable` и сохранение флагов при повторной регистрации, обобщённое автоподключение в `RunsService.compute()` (клиентские запуски, независимость `doc.*@1` от остановки `page-builder`, исключение `clientFacing = false` и `page-builder`, учёт `deniedTools`, отсутствие дубликатов, `isForbiddenPageBuilderTool`), обобщённый `riskDelta()` (`src/modules/agents/builder/risk.ts`), эталонный токен `capability-token-doc.spec.ts` | Jest, без БД | Каждый коммит (`npm test`) |
| E2E API и БД (cortex) | Обратимость миграции `1797300000000-StructuredDocxTools.ts` (`up`/`down` без удаления `page.*@1`), 11 записей `managedByPlatform = true` в `builtin_tool`, идемпотентность `POST /internal/v1/tools` с очередью `docs` и `409 tool_conflict`, защита `403 platform_tool_immutable` и `422 platform_tool_protected`, исключение `tool:use:doc.*` из `/admin/permission-catalog`, полный цикл `authorize`/`renew`/`upgrade` с `doc.*@1` и `page.create@1` (личный `harness`, каталожный агент, Space `owner`/`editor`, отказ `403` для `viewer`, остановка `page-builder`, headless/watch), каталог конструктора `/admin/agents/builder/catalog`, doc-тест `tool-registration-doc.e2e-spec.ts` | Jest + supertest, тестовая БД Postgres | Каждый коммит (`npm run test:e2e`) |
| Unit и сборка (консоль) | Обобщённый расчёт рискового диффа `dangers()` в `admin/lib/builder/diff.ts` для `page.create@1`, `doc.create@1`, `doc.read@1`, `doc.edit@1`, полнота словарей `admin/lib/i18n/i18n.test.ts`, проверка типов и сборка `admin/` | Vitest + Next.js typecheck/build | Каждый коммит (`npm --prefix admin test && npm --prefix admin run build`) |
| E2E консоли | Раздел «Инструменты» (бейджи «Предоставлен платформой» и замок на `doc.create@1`, `doc.read@1`, `doc.edit@1` и `page.create@1`, очередь `docs`, заблокированные кнопки класса риска, скрытая кнопка «Роли») и Конструктор агентов (включённые заблокированные чекбоксы для всех 4 платформенных инструментов, сохранение состояния при переключении «Все инструменты: Встроенные», отсутствие «Стало опаснее») | Playwright (`test/e2e/admin-console.e2e-spec.ts`), собранный `admin/` | Каждый коммит / перед PR |
| Сквозной на стенде | Интеграция `megabrain-cortex` ↔ `megabrain-core` ↔ `megabrain-client`: выпуск токена cortex с автоподключёнными `doc.create@1`, `doc.read@1`, `doc.edit@1`, выполнение воркеров `tools-docs` в личном чате и треде Space (`editor` создаёт и правит `.docx`, `viewer` получает `403`), рендер в split-view клиента | Стенд `megabrain-core/infra/stand` + `megabrain-client` | При приёмке |

## Исполнители

- Автотесты всех уровней (Jest unit, Jest+supertest E2E, Vitest, Playwright) разрабатывает и прогоняет разработчик изменения; названия тестов соответствуют названиям сценариев в дельта-спеках.
- Сквозную проверку на общем стенде с `megabrain-core` и `megabrain-client` выполняет разработчик; итоговую приёмку подписывает владелец продукта.

## Матрица трассировки

### tool-registry

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Платформенные инструменты структурированной работы с DOCX | 2 | Unit (cortex), E2E API и БД | 1.1, 1.2 |
| Защита платформенных инструментов DOCX от изменения и запрета | 3 | Unit (cortex), E2E API и БД | 1.2 |

### run-authorization

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Обобщённое автоподключение платформенных инструментов для клиентских запусков | 4 | Unit (cortex), E2E API и БД | 2.1, 2.2 |
| Контроль ролей Space для инструментов работы с DOCX | 2 | Unit (cortex), E2E API и БД | 2.1, 2.2 |

### admin-console

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Отображение всех автоподключаемых платформенных инструментов в разделе «Инструменты» | 1 | Unit и сборка (консоль), E2E консоли | 3.1, 3.2 |
| Обобщённое отображение платформенных инструментов в конструкторе агентов | 2 | Unit (cortex), Unit и сборка (консоль), E2E консоли | 3.1, 3.2 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Визуальная читаемость 4 строк с бейджем «Предоставлен платформой» (`page.create@1`, `doc.create@1`, `doc.read@1`, `doc.edit@1`) и описаниями очереди `docs` в разделе «Инструменты» и в Конструкторе агентов в светлой и тёмной теме | Оценка визуальной плотности, переносов длинных описаний и контрастности не формализуется полностью в DOM-проверках | Визуальный осмотр разделов «Инструменты» и `/agents/:id/edit` в браузере на стенде при приёмке |
| Согласованность формулировок концепта `megabrain-cortex-concept.md` (разделы 4.3, 6.6, 8, 12) и контрактных документов с `megabrain2-concept.md` §11.5.2 | Смысловая согласованность и перекрёстные ссылки между репозиториями требуют экспертного ревью | Ревью диффа документации при приёмке |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Создание и точечное редактирование `.docx` из личного чата и треда Space | `megabrain-cortex`, `megabrain-core`, `megabrain-client` | Клиентский запуск (`harness` / агент каталога / Space `editor`) получает от cortex подписанный токен с `doc.create@1`, `doc.read@1`, `doc.edit@1` (`approval: never`, `risk: read`) без ручных прав `tool:use:doc.*`; воркер очереди `tools-docs` валидирует токен по JWKS, создаёт и правит `.docx` в Space; `megabrain-client` отображает документ в правом split-view превью |
| Экстренная остановка `page-builder` не ломает работу с `.docx` | `megabrain-cortex`, `megabrain-core` | После `POST /api/v1/agents/page-builder/stop` новые и продлённые токены клиентских запусков теряют `page.create@1` и `can_run_agents: ["page-builder"]`, но сохраняют `doc.create@1`, `doc.read@1`, `doc.edit@1`; после `/resume` `page.create@1` возвращается |
| Защита Space-роли `viewer` и защита платформенных инструментов | `megabrain-cortex`, `megabrain-core` | Запрос токена Space от имени `viewer` отклоняется cortex с `403 forbidden`; попытки сменить класс риска `doc.*@1` или добавить `doc.*@1` / `doc.*` в `tenant_policy.deniedTools` отклоняются с `403 platform_tool_immutable` и `422 platform_tool_protected`; повторная регистрация воркером `tools-docs` возвращает `200 { registered: 0, unchanged: 3 }` |

## Критерии приёмки

- Все 14 сценариев по 6 требованиям из 3 дельта-спек (`tool-registry`, `run-authorization`, `admin-console`) покрыты автотестами (100% покрытие матрицы трассировки) и проходят без пропусков.
- 0 регрессий в существующих тестах `megabrain-cortex`, включая `schema.e2e-spec.ts`, `tools.e2e-spec.ts`, `tool-registration-doc.e2e-spec.ts`, `capability-token-doc.spec.ts`, `page-builder-runs.e2e-spec.ts`, `runs.e2e-spec.ts`, `run-authorization-spaces.e2e-spec.ts`, `shutdown.e2e-spec.ts`, `console.e2e-spec.ts`, `agent-builder.e2e-spec.ts`, `admin-console.e2e-spec.ts`.
- Команды `npm run lint`, `npm test`, `npm run test:e2e`, `npm --prefix admin test`, `npm --prefix admin run build` и `openspec validate docx-editor --strict` завершаются с кодом 0.
- Обратимость миграции `1797300000000-StructuredDocxTools.ts` подтверждена: `migration:revert` удаляет строго 3 записи `doc.*@1`, не затрагивая 8 записей `page.*@1`, а повторный `migration:run` восстанавливает их идемпотентно.
- Ни один headless/watch/CI запуск (`clientFacing = false`), системный агент `page-builder` и участник Space с ролью `viewer` не получают токен с `doc.create@1`, `doc.read@1` или `doc.edit@1`.
- Документы `docs/concept/megabrain-cortex-concept.md`, `docs/contracts/tool-registration.md` и `docs/contracts/capability-token.md` обновлены и подтверждены doc-тестами.

## Данные и стенды

- Тестовые пользователи с ролями `employee`, `agent-author`, `client-admin`, `security-officer`, `superuser`.
- Технические учётки с правами `internal:runtime`, `internal:tools`, `internal:agents:upload`.
- Пользовательский каталожный агент (без явного упоминания `doc.*@1` и отдельный агент с явным `registry:doc.create@1` в спеке), личный `harness`, системный агент `page-builder`, тестовый Space `spc_docx_test` с участниками ролей `owner`, `editor`, `viewer` и отдельный архивированный Space.
- Тестовая БД Postgres (`test/setup/global-setup.ts`), локальная сборка `admin/` для Playwright и общий стенд `megabrain-core/infra/stand` + `megabrain-client` для сквозной приёмки.
