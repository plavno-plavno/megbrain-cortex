# Test Plan

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| **Backend Unit (Jest)** | `ContextsAdminService` (RBAC, `unit-head` subtree-изоляция, metadata-only прокси к `cortex.space`, запись `audit_record`), `LlmService` (`llm.reranker_model` Vault/probe/audit/outbox), `RunsService` (`context_policy` + `has_external_tools` включая `tools_hash`), `SpacesService` (`context_policy` в `SpaceTokenClaims`), `SessionTokenService` (`dept_ancestors`), `DepartmentsAdminService` + `DirectorySyncService` (`pv` + `user.department_changed`), `PermissionReflectionService` + `RolesSeedService` (`context-curator`, `admin:contexts:*`) | Jest (`pnpm test`) | На каждый коммит / PR |
| **Admin UI Unit & Build** | Чистые хелперы валидации `<RerankerSettings />` (`llm-reranker.test.ts`) и `<ContextsSection />` (`contexts.test.ts`), полнота 9 словарей `admin/lib/i18n/`, компиляция Next.js Admin Console | `pnpm test`, `pnpm --dir admin build` (или корневой `pnpm build`) | На каждый PR |
| **Migration & Lint** | Идемпотентность `up`/`down` миграции `1797900000000-SpaceContextStage5Governance.ts`, `pnpm lint`, `pnpm build` | ESLint, `tsc`, Jest | Перед завершением этапа |

## Исполнители

- Все автоматические тесты, линт и сборка запускаются локально через `pnpm lint`, `pnpm build`, `pnpm test`.

## Матрица трассировки

### `context-governance`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Кураторские права (`admin:contexts:*`), роль `context-curator` и subtree-изоляция `unit-head` | 2 | Jest Unit | 3.1, 3.2 |
| Metadata-only API `/api/v1/admin/contexts/*`, аудит курации и политика `context_policy` | 2 | Jest Unit | 1.1, 3.1, 3.2 |
| Раздел `/contexts` в Cortex Admin Console (9 языков + RTL) | 1 | Admin UI Unit + Build | 5.1, 5.2 |

### `reranker-model-settings`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Хранение `llm.reranker_model` в `system_setting` и секрета только в OpenBao | 2 | Jest Unit | 4.1 |
| Проверка подключения реранкера (Probe), внутренний API и карточка `<RerankerSettings />` | 1 | Jest Unit + Admin UI Unit | 4.1, 4.2 |

### `run-authorization`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Передача `context_policy`, `has_external_tools` и `dept_ancestors` в токенах и служебных эндпоинтах | 2 | Jest Unit | 1.2, 2.1 |

### `org-structure`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Инвалидация `pv` и событие `user.department_changed` при смене департамента пользователя | 1 | Jest Unit | 2.2 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Визуальный осмотр `/contexts` и `/settings/llm` в браузере (включая RTL `ar`/`ur`) | Визуальная проверка отступов/адаптивности | Просмотр собранного Admin Console + автопроверка словарей и логических классов |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| `unit-head` курирует контекст своего отдела и пытается изменить `company` | Cortex → Core | Запрос на свой отдел успешен и записан в `audit_record`; запрос на `company` отклонён с `403` |
| Перенос пользователя в другой отдел при тех же ролях | Cortex → Core | `pv` увеличивается, `user.department_changed` уходит в `mb.cortex.events`, старый `dept:*` закрывается |
| Админ настраивает Cohere/локальный реранкер в `/settings/llm` | Cortex → OpenBao → Core | Ключ сохранён только в OpenBao, Probe успешен, `GET /internal/v1/llm-connections/reranker` отдаёт `secretRef` без сырого ключа |

## Критерии приёмки

- `pnpm lint`, `pnpm build`, `pnpm test` и сборка `admin/` завершаются с кодом 0 и 100% зелёных тестов.
- `ContextsAdminController` включён в `PermissionReflectionService.importControllerClasses()`.
- Ни один ответ Cortex не возвращает секрет `apiKey` реранкера или текст/чанки документов.

## Данные и стенды

- Изолированные Jest-моки репозиториев TypeORM, `VaultKv`, `OutboxService`, `AuditService` и `fetch` (для `SpaceGovernanceClient` и `probeReranker`).
