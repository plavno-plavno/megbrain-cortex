# Proposal: Системный агент генерации интерактивных HTML-страниц (`generic-page-agent`)

## Why

Пользователи и агенты megabrain2 в клиентских диалогах (личный harness, агенты каталога, треды совместных пространств) нуждаются в создании богатых интерактивных HTML-страниц (отчётов, презентаций, дашбордов, диаграмм, сравнений) без ручной настройки отдельного агента и без расширения прав вызывающего агента на песочницу. Для этого управляющий контур `megabrain-cortex` должен ввести первый поставляемый платформой системный агент `page-builder` («Конструктор страниц»), защищённый реестр инструментов семейства `page.*` и правила автоматического подключения `registry:page.create@1` с выпиской суженного дочернего токена полномочий.

## What Changes

- **Системный агент платформы `page-builder` («Конструктор страниц»):**
  - В модель каталога `agent` добавляются признаки происхождения и типа (`origin: 'tenant' | 'platform'`, `kind: 'custom' | 'system'`, `source: 'ci' | 'builder' | 'platform'`) и допускается системный владелец `'platform'` (`ownerId = NULL` при `origin = 'platform' AND kind = 'system'`, с сохранением обязательного владельца-человека для клиентских агентов).
  - Реализуется идемпотентный bootstrap системного агента `page-builder` (миграция + сервис инициализации при старте / сидировании / провижининге тенанта) с платформенной `AgentSpec` (системные инструкции + 7 просмотровых навыков `page-report`, `page-presentation`, `page-analytics`, `page-diagrams`, `page-timeline`, `page-comparison`, `page-spec` из `f-labs-io/agent-html-skills` MIT, ссылающихся ровно на 7 `systemOnly`-инструментов `page.*@1`; runtime добавляет `image.analyze` и `skill.load`, а чтение/запись в Space идут внутри инструментов `page.*` через токен запуска).
  - Жёсткая защита неизменяемости и удаления: ни один пользователь (включая администратора клиента и `superuser` через API, CI, Admin Console, Agent Builder и Cortex MCP) не может удалить, архивировать, переименовать, редактировать спеку/черновик/настройки, перевести в конструктор, опубликовать или откатить `page-builder` (серверная проверка `403 system_agent_immutable` + триггер БД против `DELETE`). Обновление спеки происходит исключительно релизами платформы (новая неизменяемая версия при изменении хэша бандла).
  - Полная наблюдаемость и телеметрия `page-builder` наравне с остальными агентами и сохранение возможности **экстренного отключения** (`POST /api/v1/agents/page-builder/stop` и `/resume`) со стороны администратора или офицера безопасности (безопасность выше неизменяемости; повторный релиз платформы не снимает статус `stopped`).
- **Реестр платформенных инструментов `page.*`:**
  - В `builtin_tool` добавляются поля `systemOnly`, `autoAttach` (`'none' | 'client-facing'`), `managedByPlatform`, `inputSchema`, `outputSchema`; поддерживается очередь `sandbox`.
  - Миграцией и идемпотентным сидированием регистрируется инструмент делегирования `registry:page.create@1` (`queue = system`, `riskClass = read`, `autoAttach = client-facing`, `managedByPlatform = true`) с контрактом входа/выхода, несъёмный для пользователей и администраторов клиента на этапе 1 (запрет добавления в `tenant_policy.deniedTools` и изменения класса риска).
  - Регистрируются 7 низкоуровневых инструментов с `systemOnly = true`, `managedByPlatform = true`, `riskClass = read`: на очереди `sandbox` (`page.write_files@1`, `page.load_data@1`, `page.build@1`, `page.behave@1`, `page.check@1`, `page.snapshot@1`) и на очереди `llm` (`page.review@1`). Валидация спек и конструктор отклоняют назначение `systemOnly`-инструментов любым агентам, кроме системного `page-builder`.
- **Авторизация запусков и суженный дочерний токен полномочий:**
  - Расширение `POST /internal/v1/runs` и таблицы `run_grant`: явный флаг `clientFacing` (с безопасным fallback для `harness` и Space-запусков) и `dataSources` для делегирования.
  - Правило автоподключения: для каждого клиентского запуска (личный harness, агент каталога из `megabrain-client`, агент в треде Space), который сам не является `page-builder` и пока `page-builder` не остановлен экстренным отключением, cortex автоматически включает `page.create@1` (`approval: never`, `risk: read`) в набор инструментов токена полномочий и добавляет `page-builder` в claim `can_run_agents`. Не-клиентские запуски (watch, CI, headless) и сам `page-builder` этот инструмент не получают.
  - Дочерняя авторизация `page-builder` (контролируемое исключение из `narrowToParent`): при вызове `POST /internal/v1/runs` с `parentRunId` и `agentId = "page-builder"` cortex проверяет, что родительский запуск принадлежит тому же пользователю, сам не является `page-builder` (защита от рекурсии) и имеет `page.create@1` в активном наборе прав, проверяет, что `page-builder` не остановлен экстренным отключением (и активный Space/роль `owner|editor` при `spaceId`), и без пересечения с инструментами родителя выдаёт суженный токен полномочий: ровно 7 системных инструментов `page.*@1` (`approval: never`, `risk: read`; runtime добавляет `image.analyze` и `skill.load`), строго без `space.read@1`/`space.save_artifact@1` (исключает сбой bootstrap на чистой БД и HITL-останов по `write`), `page.create@1`, `fs.*`, `mcp:*` и `web.fetch`, с claim `space_access` (чтение только переданных родителем `dataSources`, запись только в `artifacts/page-builder/{runId}/`) и `space_role = "agent"` в Space.
- **Админ-консоль, Конструктор агентов и документация:**
  - В каталоге агентов, карточке агента и Agent Builder отображается бейдж «Системный агент платформы» (с замком), режим только чтения без кнопок удаления/редактирования/публикации/отката/перевода в конструктор, с сохранением кнопки экстренной остановки/включения и вкладки «Сессии и телеметрия».
  - В разделе «Инструменты» и в Agent Builder инструмент `page.create@1` помечен бейджем «Предоставлен платформой» (заблокирован, несъёмный), а `systemOnly`-инструменты `page.*` скрыты из выбора в конструкторе и помечены «Только системный агент» в реестре.
  - Актуализация концепта `docs/concept/megabrain-cortex-concept.md` (раздел о системных агентах платформы и автоподключаемых инструментах) и контрактных документов `docs/contracts/`.

### Отложено на следующие этапы (этап 2+)

- Фирменные темы оформления и пользовательские логотипы организаций, управляемые в cortex.
- Настраиваемые администратором пороги визуальной проверки `page.review` и политика тенанта для отключения (opt-out) автоподключения `page.create`.
- Двусторонний интерактивный сценарий Submit round-trip (`megabrain.submit` и интерактивные навыки с отправкой данных обратно агенту: `testing-checklist`, `throwaway-editor`, `mind-map`, `brainstorm-grid`, `interactive-playground`, submit-режим `comparison-matrix`).
- Пользовательские (создаваемые клиентом) платформенные навыки и маркетплейс навыков.

## Capabilities

### New Capabilities
<!-- Все изменения расширяют существующие доменные capabilities cortex без создания искусственных обёрток. -->

### Modified Capabilities
- `agent-catalog`: поддержка системных агентов платформы (`origin = platform`, `kind = system`, `page-builder`), идемпотентный bootstrap и обновление только релизами платформы, запрет удаления/редактирования/публикации/отката, запрет назначения `systemOnly`-инструментов пользовательским агентам, видимость в списке доступных агентов.
- `tool-registry`: поддержка очереди `sandbox`, признаков `systemOnly`, `autoAttach` и `managedByPlatform`, схем входа/выхода, фиксация платформенного класса риска `read`, регистрация `registry:page.create@1` и 7 системных инструментов `page.*@1`.
- `run-authorization`: определение клиентских запусков (`clientFacing`), автоподключение `page.create@1` и claim `can_run_agents`, валидация и контролируемое исключение `narrowToParent` для дочернего запуска `page-builder` (ровно 7 системных инструментов `page.*@1` без пересечения с родительскими инструментами, claim `space_access`, запрет `space.save_artifact@1`, `page.create@1`, `fs.*`, `mcp:*`, `web.fetch`).
- `emergency-shutdown`: явное применение экстренной остановки и возобновления к системному агенту `page-builder` (приоритет безопасности над неизменяемостью, исключение `page.create@1` из новых/продлённых токенов при остановке, сохранение статуса `stopped` при обновлении релиза).
- `admin-console`: отображение `page-builder` с бейджем «Системный агент платформы» и блокировкой мутаций при сохранении экстренной остановки и телеметрии; отображение `page.create@1` как «Предоставлен платформой» (заблокирован) и `systemOnly`-инструментов `page.*` в реестре и в Agent Builder.

## Impact

- **БД и миграции:** новая миграция TypeORM для `agent`, `builtin_tool`, `run_grant` + триггер защиты системных агентов от `DELETE` + идемпотентный сидинг 8 инструментов `page.*`.
- **Сервисы и контроллеры cortex:** `src/modules/agents/` (`agent.entity.ts`, `agents.service.ts`, `agents.controller.ts`, новый `platform-agents-bootstrap.service.ts`, `builder/builder.service.ts`, `builder/builder-assistant.service.ts`), `src/modules/tools/` (`builtin-tool.entity.ts`, `tools.service.ts`, `tools.controller.ts`), `src/modules/runs/` (`run.entity.ts`, `runs.service.ts`, `runs.controller.ts`), `src/modules/console/` (`console.controller.ts`, `role-access.controller.ts`), `src/modules/spaces/spaces.service.ts`, `src/database/seeds/`.
- **Межрепозиторный контракт (`@megabrain/contracts/cortex`, координируется с `megabrain-core` и `megabrain-client`):** добавление очереди `'sandbox'` и опционального `systemOnly?: boolean` в `ToolRegistration.tools[]`, опциональных полей `clientFacing` и `dataSources` в `AuthorizeRunRequest`, опциональных claims `can_run_agents` и `space_access` в `CapabilityTokenClaims`, опциональных `origin`/`kind` в `AvailableAgents`.
- **Админ-интерфейс (`admin/`):** `admin/components/sections/agents.tsx`, `admin/components/sections/tools.tsx`, `admin/components/builder/editor.tsx`, `admin/components/builder/sections.tsx`, `admin/components/builder/context.ts`, `admin/lib/i18n/*`.
- **Документация:** `docs/concept/megabrain-cortex-concept.md`, `docs/contracts/agent-catalog.md`, `docs/contracts/tool-registration.md`, `docs/contracts/capability-token.md`.
