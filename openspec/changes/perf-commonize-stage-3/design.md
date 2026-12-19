# Design

## Context

Мотивация и полный объём структурной унификации Этапа 3 описаны в [proposal.md](./proposal.md) и отчёте аудита (`performance-and-duplication-audit.md`, разделы 2.1, 2.2). К началу Этапа 3 выполнены Этап 1 (пул БД, 7 индексов, быстрые оптимизации, устранение живых дрейфов) и Этап 2 (пропускная способность runtime, батчинг квот и Kafka, SQL-пагинация, ленивый бандл и single-flight прокси Admin Console).

Текущая структура кода `megabrain-cortex` содержит крупные блоки дублирования и небезопасные паттерны:
- `src/modules/llm/llm.service.ts` (~1 610 строк) и `admin/components/sections/llm-settings.tsx` (~1 500 строк) содержат две почти зеркальные реализации для Embedding и Reranker + 3 копии `PROBE_ERRORS` (~1 830 строк дублирования).
- `VaultKv` лежит в `src/modules/mailbox/vault-kv.ts` и импортируется 6 модулями, при этом `DirectorySettingsModule` был вынужден объявить дублирующий DI-провайдер для обхода циклической зависимости `SSO ↔ Mailbox`.
- По `src/` разбросаны 14 сырых вызовов `fetch()` (в `oidc-client.ts`, `mailbox.service.ts`, `vault-kv.ts`, `space-governance.client.ts`, `observability.service.ts`, `llm.service.ts`) без единого DNS SSRF-контроля, потокового лимита байт и гарантированного дренирования тела.
- 38 точек ad-hoc `.safeParse()` в 23 файлах и 36 транзакционных блоков `policy.bump`/`audit.record`/`outbox.enqueue` в 12 модулях, а также 5 копий поиска предков департамента (с багом `select: false` в `runs` и `spaces`), 2 копии `parseDateFilter` и 3 копии конструктора `connection:use:*`.
- `admin/package.json` не подключён к `@megabrain/contracts` (25+ локальных дублей типов), а в `admin/Dockerfile` контекст сборки — только `admin/`, поэтому `file:../...` сломает Docker-сборку.
- В `admin/` продублированы `UserQuotasCard`/`DepartmentQuotasCard` (~400 строк), два визарда (`mcp-wizard.tsx`/`database-wizard.tsx`), 3 самописные модалки без Radix a11y, 12+ блоков `busy`/`msg`, выбор движка БД, `CYR_MAP` slugifier (3 копии в Cortex), `csrf` и `formatBytes`.
- Неизменное ограничение: инвариант двухконтурной приватности (Cortex никогда не хранит, не кэширует и не возвращает контент документов, чанки, сниппеты и векторы).

## Goals / Non-Goals

### Goals
- Сократить объём дублируемого кода в `megabrain-cortex` на ~2 500–3 000 LOC через чистые, типобезопасные, тестируемые абстракции.
- Централизовать безопасность исходящих HTTP-вызовов (SSRF DNS-проверка, потоковый лимит байт, таймаут, дренирование тела) и доступ к OpenBao (`VaultModule`).
- Подключить `@megabrain/contracts` `0.2.0` в backend и `admin/` без поломки изолированной сборки `admin/Dockerfile`.
- Унифицировать ключевые UI-примитивы Admin Console с полноценной доступностью (Radix Dialog: focus trap, Escape, ARIA) и RTL/9-языковой поддержкой.

### Non-Goals
- Изменение внешних HTTP-эндпоинтов, форматов JSON-ответов, путей секретов OpenBao, событий `mb.cortex.events` или схемы таблиц БД.
- Сборка/публикация самого пакета `@megabrain/contracts` `0.2.0` (он выпускается в `megabrain-core`; в `megabrain-cortex` потребляется готовый vendored tarball `megabrain-contracts-0.2.0.tgz` и обновляется зависимость).
- Подключение `@megabrain/docx-kit` или `@megabrain/tabular` в Cortex (нарушило бы границу двух контуров — Cortex не обрабатывает документы).

## Decisions

### 1. Параметризованный `AuxiliaryModelService` + `<AuxiliaryModelSettingsCard />`
- **Решение:**
  - Ввести `src/modules/llm/probe-errors.ts` с единой таблицей классификации ошибок Probe (`timeout`, `dns`, `connection_refused`, `tls`, `unauthorized`, `forbidden`, `rate_limited`, `bad_status`, `invalid_response`, `ssrf_blocked`) для всех трёх слотов (LLM-подключения, Embedding, Reranker).
  - Вынести в `src/modules/llm/auxiliary-model.service.ts` параметризованный сервис с дескриптором слота `AuxiliaryModelSlotSpec<TStored, TUpdate, TProbe, TProbeResult, TPublicView, TInternalView>`:
    - общие шаги: чтение/сохранение `SystemSetting`, управление write-only секретом в OpenBao (`put`/`remove`/сохранение при `apiKey === undefined`), разрешение `connectionId` / `preset` / `local`, запись `audit_record`, постановка события в `outbox_event`, защита от возврата сырого ключа;
    - слот-специфические коллбэки: схема Zod, вычисление `generation` и `reindexRequired` (для `embedding`), формирование HTTP-запроса и разбор ответа Probe (через `safeFetch`).
  - `LlmService` остаётся публичным фасадом с прежними сигнатурами методов (делегируя слотам `embedding` и `reranker`), что обеспечивает 100% обратную совместимость контроллеров и тестов.
  - В `admin/components/sections/auxiliary-model-card.tsx` создать `<AuxiliaryModelSettingsCard />` (принимает конфигурацию слота, дополнительные поля через render-prop/слот, опциональный диалог подтверждения переиндексации для `embedding`, общий UX пресетов/локального URL/подключения/Probe/read-only).
- **Альтернатива:** объединить `embedding` и `reranker` в одну таблицу БД и один REST-эндпоинт. Отклонено: сломало бы контракты с `megabrain-core`, существующие ключи `system_setting` и существующие спеки `embedding-model-settings`/`reranker-model-settings`.

### 2. Глобальный `VaultModule` и единый `src/utils/http/safe-fetch.ts`
- **Решение:**
  - Создать `src/modules/vault/vault-kv.ts` и `@Global() @Module({ providers: [VaultKv], exports: [VaultKv] }) export class VaultModule {}`, импортировать `VaultModule` один раз в `AppModule`, удалить `src/modules/mailbox/vault-kv.ts` и убрать дублирующийся провайдер `VaultKv` из `DirectorySettingsModule` и `MailboxModule`.
  - Создать `src/utils/http/safe-fetch.ts`:
    - резолвит хост через `dns.lookup(..., { all: true })` до установки соединения; при `allowPrivate: false` (дефолт для пользовательских URL в LLM/Embedding/Reranker probe) отклоняет loopback (`127.0.0.0/8`, `::1`), RFC1918 (`10/8`, `172.16/12`, `192.168/16`), link-local/metadata (`169.254/16`, `fe80::/10`), ULA (`fc00::/7`) и IPv4-mapped IPv6 (`::ffff:...`); при `allowPrivate: true` (или явном allowlist для локального режима / внутренних системных вызовов OpenBao, Space Governance, корпоративного OIDC) разрешает локальные адреса по конфигу;
    - всегда устанавливает `redirect: 'manual'` (либо перепроверяет каждый редирект через тот же DNS-фильтр), обязательный `AbortSignal.timeout(timeoutMs)`;
    - предоставляет хелперы `readBoundedText(res, maxBytes)` / `readBoundedJson<T>(res, maxBytes)` (потоковое чтение `res.body.getReader()` с немедленным `reader.cancel()` при превышении `maxBytes`) и гарантированный `drainBody(res)` в `finally` при неиспользуемом теле, исключая OOM и утечку keep-alive сокетов;
    - перевести на `safeFetch` все 14 вызовов в `oidc-client.ts`, `mailbox.service.ts`, `vault-kv.ts`, `space-governance.client.ts`, `observability.service.ts`, `llm.service.ts` / `auxiliary-model.service.ts`.
- **Альтернатива:** использовать `axios` с интерцепторами. Отклонено: нативный `fetch` (Undici в Node 22+) уже используется в 14 точках, не тянет лишних абстракций, а потоковое чтение `ReadableStream` в `safe-fetch.ts` компактно и легко тестируется.

### 3. `ZodValidationPipe`, `GovernanceTransactionHelper` и общие утилиты backend
- **Решение:**
  - `src/utils/zod/zod-validation.pipe.ts`: NestJS `PipeTransform` (и хелпер `parseWithZod(schema, value, opts)` для сервисного уровня), выбрасывающий `UnprocessableEntityException` (`422`) или `BadRequestException` (`400`, задаётся опцией для сохранения существующих HTTP-кодов в конкретных контроллерах) со стандартным телом `{ code, message, issues }`. Заменяет 38 разрозненных `.safeParse()` в 23 файлах.
  - `src/utils/governance/governance-transaction.helper.ts`: инъектируемый сервис `GovernanceTransactionHelper` с методом `run(fn)` — открывает транзакцию TypeORM, предоставляет аккумулирующий контекст (`bumpPolicy()`, `audit(...)`, `emit(...)`), в конце транзакции инкрементирует `pv` ровно 1 раз (если были изменения), записывает аудит и батчево вставляет накопленные события в `outbox_event` с актуальным `pv`. Перевести на него 36 повторяющихся блоков в 12 модулях (включая `connections`, `tools`, `agents`, `roles`, `departments`, `spaces`, `llm`, `runs`, `quotas`, `devices`, `directory-sync`, `contexts`).
  - Общие утилиты backend:
    - `DepartmentsService.getAncestorsForUser(m, userId)` (однозапросный `JOIN`, переиспользуется в `RunsService`, `SpacesService`, `SessionTokenService`, `QuotasService`, `UserScopeService`);
    - `src/utils/date/parse-date-filter.ts` (используется в `AuditService` и `ObservabilityService`);
    - `src/utils/authz/connection-permission.ts` (`connectionUsePermission`, `connectionToolKey`, `connectionPermissionPrefix` — используется в `ConnectionsService`, `DatabasesController`, `RoleAccessController`).
- **Альтернатива:** внедрить `class-validator` вместо Zod. Отклонено: проект уже использует `zod` v4 и `@megabrain/contracts` на Zod; `ZodValidationPipe` унифицирует существующий стек без дублирования DTO-классов.

### 4. Подключение `@megabrain/contracts` `0.2.0` в `megabrain-cortex` и `admin/` (Docker-safe)
- **Решение:**
  - Поместить собранный пакет `@megabrain/contracts` `0.2.0` в `admin/vendor/megabrain-contracts-0.2.0.tgz` (и обновить версию зависимости в корневом `megabrain-cortex/package.json` на `0.2.0`).
  - В `admin/package.json` добавить `"@megabrain/contracts": "file:./vendor/megabrain-contracts-0.2.0.tgz"`.
  - В `admin/Dockerfile` добавить `COPY vendor ./vendor` перед `RUN npm ci --no-audit --no-fund`, чтобы сборка Docker-контекста `admin/` оставалась полностью автономной и воспроизводимой без доступа к `../megabrain-core`.
  - В `admin/next.config.mjs` добавить `transpilePackages: ["@megabrain/contracts"]`.
  - Удалить 25+ локальных дублей типов в `admin/` (`contexts.tsx`, `quotas.tsx`, `llm-settings.tsx`, `spaces.tsx`, `roles.tsx`, `tools.tsx`, `api.ts`) и заменить на реэкспорты/прямые импорты из `@megabrain/contracts` / `@megabrain/contracts/cortex`.
- **Альтернатива:** монтировать `../megabrain-core/packages/contracts` как `file:../../megabrain-core/packages/contracts` в `admin/package.json`. Отклонено: ломает `docker build admin/`, где контекст сборки ограничен директорией `admin/`.

### 5. Общие UI-примитивы Admin Console и единый кириллический slugifier
- **Решение:**
  - `<EntityQuotasCard />` (`admin/components/entity-quotas-card.tsx`): единая параметризованная карточка для `entityType: "user" | "department"` (заменяет ~400 строк дублирования в `users.tsx` и `departments.tsx`), сохраняющая отображение окон, override/бюджета, сброса сессионного окна и выдачи бонуса с подтверждением и 9-языковыми ключами.
  - `<WizardStepper />` (`admin/components/wizard-stepper.tsx`) и `<DbEnginePicker />` (`admin/components/db-engine-picker.tsx`): общие компоненты пошагового мастера (`mcp-wizard.tsx`, `database-wizard.tsx`) и выбора СУБД.
  - `<ModalDialog />` (`admin/components/ui/modal-dialog.tsx`): тонкая обёртка над `radix-ui` `Dialog` (focus trap, закрытие по `Escape`, `aria-labelledby`/`aria-describedby`, портал, RTL-совместимые отступы) взамен 3 самописных `fixed inset-0` модалок (`confirm.tsx` и локальных модалок в секциях).
  - `useAsyncAction` (`admin/lib/use-async-action.ts`): единый хук `{ run, busy, msg, setMsg, clear }` для 12+ повторяющихся блоков `setBusy`/`try/catch`/`ApiError`.
  - Единые модули `admin/lib/csrf.ts` и `admin/lib/format.ts` (`formatBytes`, форматирование чисел/дат).
  - Единый кириллический slugifier из `@megabrain/contracts` `0.2.0` (если `slugifyCyrillic` добавлен в `0.2.0` в `megabrain-core`, переиспользовать напрямую в `src/modules/spaces/spaces.service.ts`, `src/modules/agents/builder/sections.ts` и `admin/components/database-wizard.tsx`, удалив все 3 локальные таблицы `CYR_MAP`).
- **Альтернатива:** оставить самописные модалки и просто добавить обработчик `keydown`. Отклонено: `radix-ui` уже есть в `admin/package.json` (`"radix-ui": "^1.8.4"`), а самописный focus trap хрупок и хуже по a11y.

## Risks / Trade-offs

- **[Замена 38 `.safeParse()` на `ZodValidationPipe` может незаметно изменить HTTP-статус (`400` vs `422`) или поле `code` для существующих клиентов/тестов]** → `ZodValidationPipe` принимает опции `{ status?: 400 | 422; code?: string }`, чтобы в каждом контроллере сохранить точный документированный HTTP-статус и код ошибки; каждый переведённый контроллер проверяется существующими и новыми Jest-тестами.
- **[Перевод всех 14 `fetch()` на `safeFetch` с `allowPrivate: false` может заблокировать локальные серверы моделей (`http://127.0.0.1:8080`, `http://ollama:11434`) в dev/on-prem режиме]** → Политика `allowPrivate` параметризуется: для внутренних системных клиентов (`VaultKv`, `SpaceGovernanceClient`, `OidcClient`, `ObservabilityService`) и режима `local` моделей (при разрешённом env-флаге on-prem, по умолчанию запрещающем cloud metadata `169.254.169.254`) поведение явно задаётся и тестируется; внешние URL и cloud metadata всегда защищены.
- **[Зависимость Этапа 3 от артефакта `@megabrain/contracts` `0.2.0` из `megabrain-core`]** → Чёткая граница: задача подключения `0.2.0` принимает готовый `megabrain-contracts-0.2.0.tgz` из Этапа 3 `megabrain-core` и проверяет `npm --prefix admin ci` + `docker build` (или проверку копирования `vendor/`).
- **[Миграция 36 транзакционных блоков на `GovernanceTransactionHelper` затрагивает 12 модулей]** → Проводить перевод пошагово по группам модулей с запуском профильных Jest-спеков после каждой группы, сохраняя точную семантику блокировок и порядок записей аудита/outbox.

## Migration Plan

1. Требует предварительно завершённых Этапов 1 и 2 в `megabrain-cortex` и наличия собранного пакета `@megabrain/contracts` `0.2.0` (из Этапа 3 `megabrain-core`).
2. Новых миграций БД не требуется; ключи `system_setting`, пути OpenBao, REST/internal API и события `mb.cortex.events` не меняются.
3. Поместить `admin/vendor/megabrain-contracts-0.2.0.tgz`, обновить `package.json`, `admin/package.json`, `admin/Dockerfile` и `admin/next.config.mjs`.
4. Развёртывание: собрать и проверить backend (`npm run build && npm test`) и Admin Console (`npm --prefix admin run build && npm --prefix admin test`, проверка сборки `admin/Dockerfile`).
5. Откат: стандартный откат образов backend и `admin/` без изменений в БД или OpenBao.
