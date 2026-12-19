# Test Plan

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| **Backend Unit (Jest)** | `AuxiliaryModelService` (оба слота `embedding` и `reranker`: сохранение, write-only OpenBao, инкремент `generation`, `audit_record`, `outbox_event`, `PROBE_ERRORS`), глобальный `VaultModule` (единый экземпляр DI без `mailbox/vault-kv.ts`), `safe-fetch.ts` (DNS SSRF блокировка приватных/loopback/link-local/metadata IP, потоковый `maxBytes`, `drainBody`, таймаут, политика `allowPrivate`), `ZodValidationPipe` (`400`/`422`), `GovernanceTransactionHelper` (1× `policy.bump`, `audit`, батч `outbox`), единые `DepartmentsService.getAncestorsForUser`, `parseDateFilter`, `connection:use:*`, кириллический slugifier | Jest (`npm test`) | На каждый коммит / PR |
| **Admin UI Unit (Vitest)** | `<AuxiliaryModelSettingsCard />` (режимы `embedding` и `reranker`, read-only, подтверждение переиндексации, без утечки секрета), `<EntityQuotasCard />` (пользователь и департамент), `<WizardStepper />`, Radix `<ModalDialog />` (Escape, ARIA, focus), `useAsyncAction`, `<DbEnginePicker />`, единые `csrf`/`formatBytes` и слагификация из `@megabrain/contracts` `0.2.0`, импорты типов из `@megabrain/contracts` | Vitest (`npm --prefix admin test`) | На каждый коммит / PR |
| **Lint, Typecheck & Build** | Проверка типов, ESLint, полная сборка backend (`nest build`) и Admin Console (`next build` с `transpilePackages: ['@megabrain/contracts']`), проверка отсутствия локальных дублей типов и `src/modules/mailbox/vault-kv.ts` | `npm run lint`, `npm run build`, `npm --prefix admin run lint`, `npm --prefix admin run build` | Перед завершением этапа и в CI |
| **Docker Build Verification** | Автономная сборка `admin/Dockerfile` из контекста `admin/` с `COPY vendor ./vendor` без доступа к родительскому каталогу | `docker build -f admin/Dockerfile admin` (или CI build job) | В CI / перед релизом |

## Исполнители

- Разработчик этапа пишет и запускает все unit-тесты backend (`npm test`), Admin Console (`npm --prefix admin test`), проверки линта, сборки и Docker-сборки `admin/Dockerfile`; ревьюер проверяет полноту матрицы трассировки, обратную совместимость контрактов и отсутствие локальных дублей.

## Матрица трассировки

### `cortex-shared-infrastructure`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Унификация сервисов и карточек моделей эмбеддингов и реранкера | 3 | Backend Unit (Jest), Admin UI Unit (Vitest) | 1.1, 1.2 |
| Глобальный VaultModule, защищённый safe-fetch и общие пайплайны валидации и транзакций | 4 | Backend Unit (Jest) | 2.1, 2.2, 2.3, 2.4 |
| Подключение @megabrain/contracts 0.2.0 и общие UI-примитивы Admin Console | 3 | Backend Unit (Jest), Admin UI Unit (Vitest), Docker Build Verification | 3.1, 3.2, 3.3 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Доступность (a11y) Radix `<ModalDialog>` в браузере с клавиатуры (Tab/Shift+Tab focus trap, закрытие по Escape, возврат фокуса на триггер, RTL `ar`/`ur`) | Реальное поведение фокуса браузера и screen-reader атрибутов в DOM | Интерактивный проход всех 3 модальных сценариев (подтверждение остановки, сброс/бонус квоты, создание) с клавиатуры |
| Визуальная сверка `/settings/llm` (`<AuxiliaryModelSettingsCard />`) и карточек квот (`<EntityQuotasCard />`) в LTR и RTL | Визуальная целостность вёрстки после дедупликации ~1 330 строк JSX | Осмотр собранного Admin Console на `ru`, `en`, `ar` |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Настройка и Probe моделей эмбеддингов и реранкера в `/settings/llm` | Cortex Admin → Cortex Backend → OpenBao | Обе карточки работают через `<AuxiliaryModelSettingsCard />` и `AuxiliaryModelService`; секреты пишутся только в OpenBao, приватный/metadata URL в Probe отклоняется `safeFetch`, внутренние API `/internal/v1/llm-connections/{embedding,reranker}` возвращают прежний контракт без сырых ключей |
| Административное изменение прав базы данных и создание пространства с кириллическим названием | Cortex Admin → Cortex Backend | Валидация проходит через `ZodValidationPipe`, транзакция с `policy.bump` + `audit` + `outbox` — через `GovernanceTransactionHelper`, slug генерируется общим кириллическим slugifier из `@megabrain/contracts` `0.2.0` |
| Изолированная сборка Docker-образа Admin Console | `admin/Dockerfile` | `docker build admin/` успешно устанавливает vendored `@megabrain/contracts` `0.2.0` из `admin/vendor/` и собирает standalone Next.js без доступа к соседним репозиториям |

## Критерии приёмки

- `npm run lint`, `npm run build`, `npm test`, `npm --prefix admin run lint`, `npm --prefix admin test`, `npm --prefix admin run build` завершаются с кодом `0` и `100%` зелёных тестов.
- `src/modules/mailbox/vault-kv.ts` удалён; в `src/` существует ровно `1` провайдер `VaultKv` (в глобальном `VaultModule`).
- В `src/` (вне `safe-fetch.ts` и `*.spec.ts`) остаётся `0` сырых вызовов `fetch(`; все 14 исходящих HTTP-точек используют `safeFetch`.
- В `src/modules/llm/` и `admin/components/sections/llm-settings.tsx` устранено дублирование Embedding/Reranker (единый `AuxiliaryModelService`, единая `PROBE_ERRORS`, единый `<AuxiliaryModelSettingsCard />`) при `100%` прохождении существующих тестов `llm-embedding.spec.ts`, `llm-reranker.service.spec.ts`, `llm-embedding.test.ts`, `llm-reranker.test.ts`.
- В `src/` и `admin/` остаётся `0` локальных копий `CYR_MAP` и `0` локальных копий `Quota*`/`IndexStatus`/`Embedding*`/`Reranker*`/`RiskClass`/`ApprovalPolicy`/`SpaceRole` (все импортируются из `@megabrain/contracts` `0.2.0`).
- Все 3 бывшие самописные модалки в `admin/` заменены на Radix `<ModalDialog />` с поддержкой `Escape` и focus trap.
- `admin/Dockerfile` содержит `COPY vendor ./vendor` перед `npm ci`, а `admin/next.config.mjs` — `transpilePackages: ["@megabrain/contracts"]`.
- Инвариант двухконтурной приватности сохранён: Cortex не хранит и не возвращает текст документов, чанки, сниппеты или векторы.

## Данные и стенды

- Изолированные Jest-моки `DataSource`/`EntityManager`, `VaultKv`, `dns.lookup` и `fetch`/`ReadableStream` для тестов `safe-fetch.ts`, `AuxiliaryModelService` и `GovernanceTransactionHelper`.
- Vitest + jsdom/testing-library (или существующий harness `admin/`) для тестов `<AuxiliaryModelSettingsCard />`, `<EntityQuotasCard />`, `<ModalDialog />`, `<WizardStepper />` и `useAsyncAction`.
- Собранный пакет `@megabrain/contracts` `0.2.0` (`admin/vendor/megabrain-contracts-0.2.0.tgz`) из Этапа 3 `megabrain-core`.
