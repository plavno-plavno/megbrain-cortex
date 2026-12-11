# Каталог агентов: API для CI и внутренний API

Контракт между cortex, конвейером CI авторов агентов и runtime megabrain-core. Схема спеки — `AgentSpec` в `@megabrain/contracts`; ответы внутреннего API — `AgentInfo`, `AgentVersionResponse`, `AvailableAgents` в `@megabrain/contracts/cortex`. Поведение — спека `agent-catalog` (stage-1-first-launch).

Примеры ниже выполняет тест `test/e2e/agent-catalog-doc.e2e-spec.ts`.

## Загрузка версии из CI

`POST /internal/v1/agents/versions` с токеном технической учётки с правом `internal:agents:upload`.

Учётка действует от имени автора — владельца из `spec.owner.createdBy`. Автор должен быть активным пользователем с правом `admin:agents:upload` (роль «Автор агентов»); спека проверяется по его правам и лимитам его ролей. Номер версии присваивает cortex — следующий после последнего; поле `spec.version` в запросе заменяется им. `title` и `description` — название и описание агента для списка доступных агентов (необязательны; по умолчанию — идентификатор и пусто).

```json upload-request
{
  "title": "Наблюдение за ценами",
  "description": "Сравнивает прайсы поставщиков",
  "spec": {
    "id": "price-watch",
    "version": 1,
    "owner": { "tenant": "acme", "createdBy": "user:42" },
    "model": { "provider": "deepseek", "id": "deepseek-chat" },
    "instructions": "blob://specs/price-watch/instructions.md",
    "tools": [],
    "limits": { "maxSteps": 40, "maxTokens": 500000, "timeout": "30m" }
  }
}
```

Ответ `201`:

```json upload-response
{ "agentId": "price-watch", "version": 1 }
```

Отказы:
- `401` — нет учётки; `403` — у учётки нет `internal:agents:upload` или у автора нет права загрузки;
- `403 {"code": "system_agent_immutable"}` — попытка загрузить, изменить, опубликовать, откатить или удалить системный агент платформы (`kind = system`, например `page-builder`);
- `422 {"code": "invalid_spec", "errors": [...]}` — все нарушения сразу. Каждое — `{path, message, tool?}`: схема AgentSpec, инструмент не в реестре, ещё без класса риска или имеет признак `systemOnly = true` (запрещён для несистемных агентов), инструмент подключения без права `connection:use` автора, лимит выше лимита роли автора, неизвестный владелец.

Сохранённая версия неизменяема: правка — только новой версией (`PUT` версии — `409 version_immutable`, для системного агента — `403 system_agent_immutable`).

## Публикация

`POST /api/v1/agents/{agentId}/versions/{version}/publish` с сессионным токеном пользователя (право маршрута `admin:agents:publish`). Публиковать может владелец агента или пользователь с правом `agent:publish:{agentId}`. Публикация переносит указатель «текущая»; идущие запуски остаются на своей версии.

## Внутренний API для runtime

Токен технической учётки с правом `internal:runtime`.

`GET /internal/v1/agents/price-watch` — агент и текущая версия (`null`, пока не опубликован):

```json agent-response
{ "id": "price-watch", "status": "active", "currentVersion": 1 }
```

`GET /internal/v1/agents/{agentId}/versions/{version}` — спека версии `{agentId, version, spec}`. Повторное чтение побайтно одинаково. Нет версии — `404 {"code": "version_not_found"}`; нет агента — тот же ответ.

`GET /internal/v1/users/{userId}/agents` — опубликованные и не остановленные агенты, на запуск которых у пользователя есть право `agent:run:{agentId}`, а также активные системные агенты платформы (`origin = "platform"`, `kind = "system"`):

```json available-response
{
  "agents": [
    {
      "id": "page-builder",
      "title": "Конструктор страниц",
      "description": "Системный агент платформы для генерации, интерактивной и визуальной проверки автономных однофайловых HTML-страниц (отчётов, презентаций, аналитических дашбордов, диаграмм, дорожных карт, матриц сравнения и спецификаций).",
      "version": 1,
      "origin": "platform",
      "kind": "system"
    },
    {
      "id": "price-watch",
      "title": "Наблюдение за ценами",
      "description": "Сравнивает прайсы поставщиков",
      "version": 1,
      "origin": "tenant",
      "kind": "custom"
    }
  ]
}
```

При экстренной остановке (`POST /api/v1/agents/page-builder/stop`) системный агент пропадает из `AvailableAgents` всех пользователей до обратного включения.
