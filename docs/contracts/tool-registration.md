# Регистрация встроенных инструментов

Контракт между релизом воркеров megabrain-core и cortex. Схема — `ToolRegistration` в `@megabrain/contracts/cortex`; поведение — спека `tool-registry` (stage-1-first-launch).

## Запрос

`POST /internal/v1/tools` с токеном технической учётки с правом `internal:tools` (учётку заводит оператор платформы; пользовательский токен не принимается).

Тело:
- `release` — Build ID релиза воркеров;
- `tools[]` — `name` (`[a-z0-9][a-z0-9._-]*`), `version` (целое ≥ 1), `queue` (класс очереди: `llm`, `mcp`, `web-fetch`, `docs`, `space`, `system`, `device`, `notify`, `sandbox`), необязательные `description` и `systemOnly` (`boolean`, по умолчанию `false`).

Пример (выполняется тестом `test/e2e/tool-registration-doc.e2e-spec.ts`):

```json request
{
  "release": "workers-2026.12.08-1",
  "tools": [
    { "name": "web.fetch", "version": 1, "queue": "web-fetch", "description": "Загрузка страницы по адресу" },
    { "name": "doc.parse", "version": 2, "queue": "docs", "description": "Разбор документа" }
  ]
}
```

Ответ `200`:

```json response
{ "registered": 2, "unchanged": 0 }
```

## Правила

- Регистрация идёт одной транзакцией: новая пара «имя и версия» добавляется, совпадающая пропускается (`unchanged`) с сохранением платформенных признаков (`systemOnly`, `autoAttach`, `managedByPlatform`, `riskClass`, `inputSchema`, `outputSchema`). Повтор того же релиза безопасен.
- Существующая пара с другим классом очереди — `409 {"code": "tool_conflict"}`; ничего из запроса не сохраняется. Новую очередь — только новой версией инструмента.
- Неверное тело — `400 {"code": "invalid_request"}`; нет учётки или права — `401`/`403`.
- Только что зарегистрированный обычный инструмент **не допущен**: у него нет класса риска. Спека агента со ссылкой на него не проходит валидацию, а в права запуска он не попадает, пока администратор клиента не назначит класс (`PUT /api/v1/tools/{name}/{version}/risk-class`, `{"riskClass": "read|write|external|irreversible"}`, право `admin:tools:risk`). Смена класса поднимает версию политики.
- **Платформенные инструменты (`managedByPlatform = true`):** мигрируются и сидируются платформой с фиксированным `riskClass = "read"`:
  - `page.create@1` (`queue = system`, `autoAttach = client-facing`, `systemOnly = false`) с JSON-схемами входа и выхода — автоматически подключается клиентским запускам при активном `page-builder`;
  - `doc.create@1`, `doc.read@1`, `doc.edit@1` (`queue = docs`, `autoAttach = client-facing`, `systemOnly = false`, `riskClass = read`, `managedByPlatform = true`) с JSON-схемами входа и выхода (`DocBlueprint` v1 и `applyDocPatch`) — автоматически подключаются всем клиентским запускам независимо от статуса `page-builder`;
  - 6 инструментов `page.write_files@1`, `page.load_data@1`, `page.build@1`, `page.behave@1`, `page.check@1`, `page.snapshot@1` (`queue = sandbox`, `systemOnly = true`) и `page.review@1` (`queue = llm`, `systemOnly = true`) — назначаются исключительно системному агенту `page-builder`.
  - Изменение класса риска платформенного инструмента отклоняется с `403 {"code": "platform_tool_immutable"}`.
  - Включение платформенного инструмента в `tenant_policy.deniedTools` (`PUT /api/v1/policy`) отклоняется с `422 {"code": "platform_tool_protected"}`.
- Пользователю обычный инструмент доступен при праве `tool:use:{name}` (на все версии). Платформенные инструменты `autoAttach = client-facing` и `systemOnly`-инструменты системного агента допускаются по правилам платформенной авторизации без ручного назначения `tool:use`.

## Когда вызывать

Один раз при выкатке нового релиза воркеров, до перевода на него очередей Temporal. Ошибка регистрации останавливает выкатку.
