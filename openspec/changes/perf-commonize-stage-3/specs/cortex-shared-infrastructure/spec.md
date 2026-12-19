# Spec Delta

## Purpose

Определяет единую общую инфраструктуру и переиспользуемые примитивы `megabrain-cortex` (backend и Admin Console): унифицированный стек вспомогательных моделей эмбеддингов и реранкера, глобальный `VaultModule`, защищённый `safe-fetch`, единые пайплайны Zod-валидации и governance-транзакций, подключение `@megabrain/contracts` `0.2.0` и общие доступные UI-примитивы Admin Console без изменения внешних контрактов (концепт cortex 10.2, 12, 13; концепт контекстов 8.1; аудит 2.1, 2.2).

## ADDED Requirements

### Requirement: Унификация сервисов и карточек моделей эмбеддингов и реранкера
Настройки вспомогательных моделей эмбеддингов и реранкера SHALL использовать единый параметризованный `AuxiliaryModelService`, единую таблицу ошибок `PROBE_ERRORS` и единый компонент `<AuxiliaryModelSettingsCard />` вместо дублирования ~1 830 строк, сохраняя на 100% прежние REST, internal и outbox контракты без раскрытия секретов (концепт контекстов 8.1, 12; аудит 2.2).

#### Scenario: Полная обратная совместимость контрактов Embedding и Reranker через AuxiliaryModelService
- **WHEN** администратор или runtime обращается к `GET/PUT /api/v1/admin/settings/llm/{embedding,reranker}`, `POST .../probe` или `GET /internal/v1/llm-connections/{embedding,reranker}`
- **THEN** оба слота обслуживаются через единый `AuxiliaryModelService` и единую таблицу `PROBE_ERRORS`, сохраняя ключи `system_setting`, пути OpenBao `megabrain/llm/{embedding,reranker}`, инкремент `generation` для эмбеддингов, события `llm.{embedding,reranker}_model_changed` и отсутствие сырого `apiKey` в ответах

#### Scenario: Отображение карточек Embedding и Reranker через общий `<AuxiliaryModelSettingsCard />`
- **WHEN** страница `/settings/llm` рендерит настройки эмбеддингов и реранкера в режиме редактирования или только чтения
- **THEN** обе карточки используют единый `<AuxiliaryModelSettingsCard />` с пресетами, локальным URL, подключением и кнопкой «Проверить», при этом слот эмбеддингов сохраняет поля `dimensions`/`batchSize` и диалог подтверждения переиндексации, а слот реранкера — поле `topN`

#### Scenario: Единая классификация ошибок Probe для LLM, Embedding и Reranker
- **WHEN** проверка подключения завершается ошибкой DNS, таймаута, HTTP `401`/`403` или `429` для любого из слотов (LLM, Embedding, Reranker)
- **THEN** возвращается согласованный код ошибки из единой таблицы `PROBE_ERRORS` без утечки внутренних деталей секрета или стека

### Requirement: Глобальный VaultModule, защищённый safe-fetch и общие пайплайны валидации и транзакций
Backend Cortex SHALL вынести единый глобальный `VaultModule`, перевести все внешние `fetch`-вызовы на `safe-fetch.ts` (DNS SSRF-проверка, потоковый лимит байт и дренирование тела) и унифицировать валидацию (`ZodValidationPipe`), governance-транзакции (`GovernanceTransactionHelper`), предков отделов, `parseDateFilter` и права `connection:use:*` (концепт cortex 10.2, 13; аудит 2.2).

#### Scenario: Единый глобальный VaultModule без дублирования DI и зависимости от mailbox
- **WHEN** запускается DI-контейнер NestJS (`AppModule`, включая `DirectorySettingsModule`, `ConnectionsModule`, `LlmModule`, `MailboxModule`)
- **THEN** все 6 модулей получают единый экземпляр `VaultKv` из глобального `VaultModule`, файл `src/modules/mailbox/vault-kv.ts` удалён, а `DirectorySettingsModule` не объявляет повторный провайдер `VaultKv`

#### Scenario: Защита от SSRF, OOM и утечки сокетов в safe-fetch.ts
- **WHEN** `safeFetch` вызывается с пользовательским URL (например, probe модели/подключения), который резолвится в loopback/приватный/link-local IP (при `allowPrivate = false`), либо upstream возвращает тело больше `maxBytes`, либо отвечает статусом ошибки без чтения тела
- **THEN** приватный адрес отклоняется до отправки запроса, ответ свыше `maxBytes` прерывается потоково без полной буферизации в памяти, а неиспользуемое тело ответа дренируется/отменяется для освобождения сокета
- **AND** внутренние системные вызовы (OpenBao, Space Governance, OIDC) явно задают политику доступа и таймауты через `safeFetch`

#### Scenario: Единые ZodValidationPipe и GovernanceTransactionHelper
- **WHEN** контроллер получает невалидный JSON-пейлоад либо сервис выполняет мутацию политик/ролей/подключений с аудитом и outbox
- **THEN** `ZodValidationPipe` формирует единый структурированный ответ HTTP `400`/`422` с полем `code` и деталями ошибок, а `GovernanceTransactionHelper` атомарно выполняет `policy.bump`, `audit.record` и батчевую запись `outbox.enqueue` в одной транзакции

#### Scenario: Общие утилиты предков департаментов, фильтра дат и прав подключений
- **WHEN** `RunsService`, `SpacesService`, `SessionTokenService`, `AuditService`, `ObservabilityService`, `ConnectionsService` и `DatabasesController` вычисляют предков отдела, диапазон дат или ключи `connection:use:*`
- **THEN** все модули используют единый `DepartmentsService.getAncestorsForUser` (без бага `select: false`), общий `parseDateFilter` и общий хелпер `connection:use:*` без локальных копий

### Requirement: Подключение @megabrain/contracts 0.2.0 и общие UI-примитивы Admin Console
Cortex и Admin Console SHALL использовать `@megabrain/contracts` `0.2.0` (в `admin/` через Docker-совместимый vendored `.tgz` и `transpilePackages`) и переиспользуемые UI-примитивы `<EntityQuotasCard>`, `<WizardStepper>`, доступный Radix `<ModalDialog>`, `useAsyncAction`, `<DbEnginePicker>`, общий кириллический slugifier и `csrf`/`formatBytes` без контента документов (концепт cortex 12; аудит 2.1, 2.2).

#### Scenario: Docker-совместимая сборка admin/ с vendored @megabrain/contracts 0.2.0
- **WHEN** выполняется сборка `admin/` (включая изолированную сборку Docker-образа по `admin/Dockerfile` без доступа к родительскому каталогу `../megabrain-core`)
- **THEN** `admin/Dockerfile` копирует `vendor/` до `npm ci`, `admin/next.config.mjs` включает `transpilePackages: ["@megabrain/contracts"]`, а `admin/` импортирует `Quota*`, `SpaceRole`, `ApprovalPolicy`, `RiskClass`, `LlmKind`, `Embedding*`, `Reranker*`, `IndexStatus` напрямую из `@megabrain/contracts` `0.2.0`

#### Scenario: Общие примитивы квот, визарда, модального окна и асинхронных действий
- **WHEN** администратор открывает карточки квот пользователя/департамента, визарды MCP/БД или диалоги подтверждения/создания
- **THEN** квоты рендерятся через единый `<EntityQuotasCard>`, визарды — через `<WizardStepper>` и `<DbEnginePicker>`, модальные окна — через доступный Radix `<ModalDialog>` (поддержка Escape, focus trap, `aria-labelledby`), а состояние загрузки и ошибок управляется через `useAsyncAction`

#### Scenario: Единый кириллический slugifier и общие утилиты csrf/formatBytes
- **WHEN** создаётся пространство, секция билдера агента или подключение БД с кириллическим названием либо выполняется CSRF-защищённый вызов / форматирование размеров
- **THEN** `spaces.service.ts`, `builder/sections.ts` и `admin/components/database-wizard.tsx` используют единую функцию транслитерации/слагификации из `@megabrain/contracts` (без локальных копий `CYR_MAP`), а `admin/` использует единые модули `csrf` и `formatBytes`
