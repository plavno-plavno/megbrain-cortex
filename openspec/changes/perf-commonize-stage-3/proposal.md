# Proposal

## Why

Аудит дублирования кода (`performance-and-duplication-audit.md`, разделы 2.1–2.2) выявил в `megabrain-cortex` (backend и `admin/`) несколько тысяч строк структурного дублирования, создающего риск расхождения контрактов, уязвимостей SSRF/OOM и высокой стоимости сопровождения: логика и UI моделей эмбеддингов и реранкера продублированы на ~1 830 строк (`llm.service.ts` + `llm-settings.tsx` + 3× `PROBE_ERRORS`), `VaultKv` размещён в `src/modules/mailbox/` с дублированием DI-провайдера в `DirectorySettingsModule`, 14 сырых вызовов `fetch()` не имеют единообразной SSRF DNS-защиты, потокового ограничения размера ответа и дренирования тела, 38 мест содержат ad-hoc `.safeParse()`, 36 блоков дублируют тройку `policy.bump`/`audit.record`/`outbox.enqueue`, `admin/` не подключён к `@megabrain/contracts` (дублируя 25+ типов), а в UI дублируются карточки квот (`UserQuotasCard`/`DepartmentQuotasCard`), два визарда, три самописных модальных окна без Radix a11y/Esc и кириллический slugifier (`CYR_MAP` в 3 местах Cortex). Этап 3 проводит структурную общизацию `megabrain-cortex` при 100% сохранении всех REST/internal/outbox-контрактов и двухконтурной приватности.

## What Changes

- **Унификация вспомогательных моделей эмбеддингов и реранкера (`cortex-shared-infrastructure`):**
  - Ввести параметризованный `AuxiliaryModelService` (конфигурация слота `embedding` / `reranker`: ключ `system_setting`, путь OpenBao, пресеты, валидатор, probe-обработчик, аудит, событие outbox) и единую таблицу классификации ошибок `PROBE_ERRORS` в `src/modules/llm/`.
  - Ввести единый компонент `<AuxiliaryModelSettingsCard />` в `admin/components/sections/`, унифицирующий ~930 строк `EmbeddingSettings` и `RerankerSettings` в `llm-settings.tsx` (с сохранением специфических полей вроде `dimensions`/`batchSize` и подтверждения переиндексации для эмбеддингов и `topN` для реранкера).
  - Сохранить на 100% все существующие REST-маршруты (`/api/v1/admin/settings/llm/{embedding,reranker}` и `.../probe`), internal API (`/internal/v1/llm-connections/{embedding,reranker}`) и outbox-события (`llm.embedding_model_changed`, `llm.reranker_model_changed`).
- **Глобальный `VaultModule`, защищённый `safe-fetch.ts` и единые пайплайны валидации/транзакций (`cortex-shared-infrastructure`):**
  - Вынести `VaultKv` в глобальный `src/modules/vault/vault.module.ts` (`@Global()`), удалив `src/modules/mailbox/vault-kv.ts` и дублирующийся провайдер в `DirectorySettingsModule`.
  - Создать `src/utils/http/safe-fetch.ts` с проверкой DNS на SSRF (отклонение приватных/loopback/link-local адресов для пользовательских URL с белым списком внутренних сервисов вроде Vault/Space/OIDC), потоковым ограничением размера ответа (`maxBytes`), обязательным таймаутом и дренированием тела при ошибках/редиректах; перевести на него все 14 сырых вызовов `fetch()` в `src/`.
  - Создать `src/utils/zod/zod-validation.pipe.ts` и `src/utils/governance/governance-transaction.helper.ts`, постепенно заменяя 38 ad-hoc `.safeParse()` в 23 файлах (единый контракт HTTP `400`/`422`) и 36 повторяющихся транзакционных блоков `policy.bump` / `audit.record` / `outbox.enqueue` в 12 модулях (включая батчевую запись outbox).
  - Унифицировать общие утилиты backend: единый `DepartmentsService.getAncestorsForUser` (убирающий 5 копий поиска предков и баг `select: false` в `runs` и `spaces`), общий `parseDateFilter` (2 копии) и общий конструктор прав `connection:use:*` (3 копии).
- **Подключение `@megabrain/contracts` `0.2.0` и общие UI-примитивы Admin Console (`cortex-shared-infrastructure`):**
  - Обновить `megabrain-cortex` и подключить `admin/` к `@megabrain/contracts` `0.2.0` через Docker-безопасный vendored `.tgz` (`admin/vendor/megabrain-contracts-0.2.0.tgz` + `COPY vendor ./vendor` в `admin/Dockerfile` + `transpilePackages: ['@megabrain/contracts']` в `admin/next.config.mjs`), удалив 25+ локальных дублей типов (`Quota*`, `SpaceRole`, `ApprovalPolicy`, `RiskClass`, `LlmKind`, `Embedding*`, `Reranker*`, `IndexStatus`).
  - Извлечь общие UI-примитивы в `admin/components/` и `admin/lib/`: `<EntityQuotasCard>` (вместо ~400 строк дублирования `UserQuotasCard` и `DepartmentQuotasCard`), `<WizardStepper>` (общий для `mcp-wizard.tsx` и `database-wizard.tsx`), доступный Radix `<ModalDialog>` (focus trap, Escape, ARIA, вместо 3 самописных модалок), хук `useAsyncAction` (вместо 12+ блоков `busy`/`msg`), `<DbEnginePicker>`, единый кириллический slugifier (`CYR_MAP`, разделяемый с `@megabrain/contracts` `0.2.0` в `spaces.service.ts`, `builder/sections.ts` и `database-wizard.tsx`) и общие `csrf`/`formatBytes`.

## Что отложено на следующие этапы

- **Кросс-репозиторная публикация пакетов в `megabrain-core` (`@megabrain/contracts` `0.2.0`, `@megabrain/docx-kit`, `@megabrain/tabular`) и рефакторинг `megabrain-client`:** выпуск артефакта `@megabrain/contracts` `0.2.0` ведётся в Этапе 3 `megabrain-core`; данный этап в `megabrain-cortex` подключает уже собранный vendored `.tgz` и не дублирует код `@megabrain/docx-kit` / `@megabrain/tabular` (Cortex не парсит и не хранит документы).
- **Дальнейшая модульная декомпозиция по мере роста продукта:** вынос единого общего репозитория утилит между `src/` и `admin/` за пределы `@megabrain/contracts` (например, отдельного npm-монорепозитория) сознательно не выполняется, чтобы сохранить автономность сборки Docker-образа `admin/Dockerfile`.
- **Инвариант двухконтурной приватности (навсегда вне области Cortex):** ни один унифицированный сервис, `safe-fetch` или UI-примитив Cortex не хранит, не логирует и не отображает текст документов, чанки, сниппеты или векторы.

## Capabilities

### New Capabilities

- `cortex-shared-infrastructure`: унификация сервисов и карточек моделей эмбеддингов и реранкера (`AuxiliaryModelService`, `<AuxiliaryModelSettingsCard />`), глобальный `VaultModule`, `safe-fetch.ts` (SSRF/byte-cap/draining), `ZodValidationPipe`, `GovernanceTransactionHelper`, общие утилиты backend, подключение `@megabrain/contracts` `0.2.0` (Docker-safe vendored `.tgz`) и общие UI-примитивы Admin Console.

### Modified Capabilities

Нет (все существующие функциональные контракты, включая `embedding-model-settings`, `reranker-model-settings`, `token-quotas`, `context-governance` и `admin-console`, сохраняют 100% обратную совместимость по REST/internal API, OpenBao-ключам и событиям `mb.cortex.events`).

## Impact

- Backend Cortex (`src/`): `src/modules/vault/` (новый глобальный модуль), `src/modules/mailbox/` (удаление `vault-kv.ts`), `src/modules/directory/directory-settings.module.ts`, `src/modules/llm/` (`auxiliary-model.service.ts`, `probe-errors.ts`, упрощение `llm.service.ts`), `src/utils/http/safe-fetch.ts`, `src/utils/zod/zod-validation.pipe.ts`, `src/utils/governance/governance-transaction.helper.ts`, `src/modules/departments/`, `src/modules/spaces/`, `src/modules/agents/builder/`, `src/modules/audit/`, `src/modules/connections/`, `src/modules/sso/`, `src/modules/contexts/`, `src/modules/observability/`, `package.json`.
- Admin Console (`admin/`): `admin/package.json`, `admin/Dockerfile`, `admin/next.config.mjs`, `admin/vendor/megabrain-contracts-0.2.0.tgz`, `admin/components/sections/auxiliary-model-card.tsx`, `admin/components/sections/llm-settings.tsx`, `admin/components/entity-quotas-card.tsx`, `admin/components/wizard-stepper.tsx`, `admin/components/ui/modal-dialog.tsx`, `admin/components/db-engine-picker.tsx`, `admin/lib/use-async-action.ts`, `admin/lib/format.ts`, `admin/lib/csrf.ts`, обновления в `users.tsx`, `departments.tsx`, `contexts.tsx`, `mcp-wizard.tsx`, `database-wizard.tsx`.
- Docker и безопасность: `admin/Dockerfile` самодостаточен (копирует `vendor/` до `npm ci`), а все 14 исходящих HTTP-вызовов backend проходят через единый защищённый `safe-fetch.ts`.
