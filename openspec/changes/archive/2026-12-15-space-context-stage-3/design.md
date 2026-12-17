# Design

## Context

См. мотивацию и скоуп в [proposal.md](./proposal.md).
В `megabrain-cortex` уже реализован механизм платформенных инструментов (`src/modules/tools/platform-tools.ts`, `tools.service.ts`) и их автоподключения в `RunsService.compute` (`src/modules/runs/runs.service.ts`). Сейчас `RunsService.compute` для всех `eligibleAutoAttach` выставляет захардкоженное `approval: 'never'`, так как до этапа 3 все автоподключаемые инструменты (`page.create@1`, `doc.{create,read,edit}@1`, `context.{search,read,list}@1`) имели `riskClass = 'read'`. С добавлением `context.save@1` и `context.share@1` (`riskClass = 'write'`) этот хардкод небезопасен и нарушает концепт §9.2 и §10.

## Goals / Non-Goals

**Goals:**
- Зарегистрировать `context.save@1` и `context.share@1` (`riskClass = 'write'`, `queue = 'space'`, `autoAttach = 'client-facing'`, `managedByPlatform = true`) и расширить `context.search@1` полем `contextIds` без ломки существующих инструментов.
- Гарантировать, что `RunsService.compute` выдаёт `approval: 'always'` для write-инструментов контекста (и безусловно для `context.share@1`), сохраняя `approval: 'never'` для `read`-инструментов автоподключения.
- Поддержать идемпотентный накат и чистый откат миграции БД.

**Non-Goals:**
- Хранение самих именованных контекстов, участников и снимков в Cortex (двухконтурная приватность — всё это живёт в `mb_context` на стороне `megabrain-core`).
- Админ-интерфейс `/contexts` и кураторские политики `Verified`/`sensitivity` (этап 5).

## Decisions

### 1. Контрактные ключи и схемы `context.save@1` / `context.share@1`
- **Выбор:** `megabrain-cortex` импортирует `CONTEXT_SAVE_TOOL_KEY`, `CONTEXT_SHARE_TOOL_KEY` и обновлённый `PLATFORM_CONTEXT_TOOL_KEYS` напрямую из `@megabrain/contracts/cortex` (подключённого через `file:../megabrain-core/packages/contracts`), добавляет `CONTEXT_SAVE_INPUT_SCHEMA`/`OUTPUT_SCHEMA`, `CONTEXT_SHARE_INPUT_SCHEMA`/`OUTPUT_SCHEMA` и `contextIds` в `CONTEXT_SEARCH_INPUT_SCHEMA` в `src/modules/tools/platform-tools.ts`.
- **Обратимая миграция `1797700000000-SpaceContextStage3Tools.ts`:**
  - `up`: идемпотентный `INSERT ... ON CONFLICT (name, version) DO UPDATE` для `context.save@1` и `context.share@1` + `UPDATE builtin_tool SET input_schema = ... WHERE name = 'context.search' AND version = 1 AND managed_by_platform = true`.
  - `down`: удаление `context.save@1` и `context.share@1` (с `managed_by_platform = true`) и возврат `input_schema` для `context.search@1` к схеме этапа 2 без `contextIds`.
- **Защита платформенных инструментов:** существующие проверки в `ToolsService.setRiskClass` (`managedByPlatform === true → 403 platform_tool_immutable`), `RunsController.updatePolicy` (`managedByPlatform === true → 422 platform_tool_protected`) и `AuthzService` (исключение из каталога прав ролей) автоматически покрывают `context.save@1` и `context.share@1`.

### 2. Расчёт `approval` для `eligibleAutoAttach` в `RunsService.compute`
- **Выбор:** Выделить чистую вспомогательную функцию `autoAttachApproval(key: string, risk: RiskClass): ApprovalPolicy`:
  ```ts
  export function autoAttachApproval(key: string, risk: RiskClass): ApprovalPolicy {
    if (key === CONTEXT_SHARE_TOOL_KEY) return 'always';
    return defaultApproval(risk); // 'read' -> 'never', 'write' | 'external' | 'irreversible' -> 'always'
  }
  ```
- **Почему именно так:**
  - Для всех существующих `read` автоподключаемых инструментов (`page.create@1`, `doc.*@1`, `context.{search,read,list}@1`) поведение остаётся на 100% прежним (`approval: 'never'`).
  - Для `context.save@1` (`write`) и `context.share@1` (`write`) автоматически назначается `approval: 'always'`, согласованное с `src/modules/authz/approval.ts`.
  - Даже если в будущем класс риска другого инструмента изменится, явная проверка `key === CONTEXT_SHARE_TOOL_KEY` гарантирует `approval: 'always'` для шаринга.
  - Поскольку `wanted` из `AgentSpec` пропускает ключи из `autoAttachKeys` и они добавляются централизованно через `eligibleAutoAttach`, ни одна пользовательская `AgentSpec` не сможет ослабить `approval` для `context.share@1` или `context.save@1`.
- **Альтернатива:** Завести отдельное поле `forcedApproval` в таблице `builtin_tool`. Отвергнуто на этапе 3 как избыточная миграция схемы ради одного правила; централизованная функция + защита в `policy.ts` на стороне `core` дают двойной контур без усложнения таблицы `builtin_tool`.

## Risks / Trade-offs

- **[Risk] Зависимость порядка сборки между `megabrain-core/packages/contracts` и `megabrain-cortex`** → В `tasks.md` явно зафиксировано: перед сборкой и тестами `megabrain-cortex` должен быть собран `@megabrain/contracts` с `CONTEXT_SAVE_TOOL_KEY` и `CONTEXT_SHARE_TOOL_KEY`.
- **[Risk] Существующие unit-тесты `runs.service.spec.ts` проверяют точный список автоподключаемых инструментов** → При реализации обновить ожидания в `runs.service.spec.ts` и `tools.service.spec.ts` с добавлением явных кейсов на `approval: 'always'` и попытку ослабления из `AgentSpec`.

## Migration Plan

1. Собрать обновлённый `@megabrain/contracts` в `megabrain-core`.
2. Применить миграцию `1797700000000-SpaceContextStage3Tools.ts` (`pnpm migration:run`).
3. Развернуть обновлённый `megabrain-cortex`; новые токены полномочий сразу будут выдавать `context.save@1` и `context.share@1` с `approval: 'always'`.
4. Откат: `pnpm migration:revert` удалит `context.save@1` / `context.share@1` и вернёт схему `context.search@1` этапа 2.
