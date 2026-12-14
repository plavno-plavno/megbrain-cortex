# Токен полномочий запуска

Контракт cortex ↔ megabrain-core. Схема claims — `CapabilityTokenClaims` в `@megabrain/contracts/cortex`; поведение — спека `run-authorization` (stage-1-first-launch).

## Формат

JWT, подпись **ES256** ключом назначения `capability` (отдельный от сессионного), `kid` в заголовке. Открытые ключи — `GET /.well-known/jwks.json`. Срок — настройка `CORTEX_CAPABILITY_TOKEN_TTL_SEC` (по умолчанию 300 с).

| Claim | Значение |
|---|---|
| `iss`, `iat`, `exp`, `jti` | издатель, время выдачи и истечения, идентификатор |
| `aud` | всегда `megabrain-run` |
| `sub` | пользователь запуска, `user:{id}` |
| `tenant` | клиент установки |
| `run_id` | запуск |
| `agent` | `{id, version}` — версия, на которой выданы права |
| `tools` | перечень `{key, approval, risk}` по возрастанию `key`; **или** |
| `tools_hash` | `sha256:…` канонического вида набора (`toolsHash` из contracts), если перечень больше `CORTEX_TOOLS_HASH_THRESHOLD_BYTES` (8 КБ) |
| `limits` | `{maxSteps, maxTokens, timeout}` — наименьшие из спеки, ролей пользователя и политики клиента |
| `pv` | версия политики клиента на момент выдачи |
| `space_id`, `space_role` | *(опционально, для Space)* `shared:{spaceId}` и роль (`owner`, `editor`, либо `agent` для системного `page-builder`) |
| `can_run_agents` | *(опционально)* делегируемые системные цели (например `["page-builder"]` на клиентских запусках с автоподключённым `page.create@1`) |
| `space_access` | *(опционально, для `page-builder`)* суженная область доступа к Space: `{read: string[], writePrefix: "artifacts/page-builder/{runId}/"}` |
| `quota` | *(опционально, при настроенных возобновляемых квотах)* `{remainingUnits, limitingScope, limitingWindow, resetsAt, departmentName?, weights: {input, cachedInput, output, modelMultiplier}}` — не сериализуется, если квоты не заданы |

`key` — `web.fetch@1` для инструментов реестра, `mcp:erp/stock.get` для инструментов подключений. Секретов подключений и ссылок на них в токене нет.

## Как считаются права

Пересечение трёх наборов: инструменты спеки версии; инструменты, доступные пользователю (класс риска назначен, право `tool:use:{имя}` или `connection:use:{подключение}:{инструмент}`, подключение открыто, инструмент есть на сервере); не запрещённые политикой клиента (`deniedTools`, `mcp:erp/*` — всё подключение). Для обычного дочернего запуска — ещё и не шире набора инициатора (`narrowToParent`). `approval` — политика класса риска («чтение» — `never`, остальные — `always`), ужесточённая значением спеки по таблице `combineApproval`.

**Клиентские запуски и обобщённое автоподключение (`autoAttach = client-facing`):** для клиентского запуска (`clientFacing = true`, либо личного `harness` / Space-запуска при отсутствии явного `clientFacing = false`), который сам не является системным агентом `page-builder`, cortex автоматически добавляет все активные платформенные инструменты с `autoAttach = client-facing` (`approval: "never"`, `risk: "read"`, без требования `tool:use:*`, с защитной проверкой `!deniedByPolicy` и без дубликатов при упоминании в спеке):
- `doc.create@1`, `doc.read@1`, `doc.edit@1` (очередь `docs`) — прямые инструменты структурированной работы с `.docx`; не добавляют записей в `can_run_agents` и остаются доступными клиентским запускам независимо от экстренной остановки `page-builder`;
- `page.create@1` (очередь `system`) — добавляется вместе с `"page-builder"` в claim `can_run_agents` только пока системный агент `page-builder` активен.

При `clientFacing = false` (watch/CI/headless), для обычного агента каталога без `clientFacing = true` и без `spaceId`, а также для системного `page-builder` ни один `autoAttach = client-facing` инструмент не добавляется. В совместных пространствах Space авторизация допускается только для ролей `owner` и `editor` (`viewer` и посторонние получают `403 forbidden`, архивированный Space — `409 conflict`). Признак `clientFacing` сохраняется в `run_grant` и пересчитывается на каждом `/renew` и `/upgrade`.

**Делегирование системного агента `page-builder` (контролируемое исключение из `narrowToParent`):** при вызове `POST /internal/v1/runs` для `page-builder` с `parentRunId` cortex проверяет, что родитель принадлежит тому же пользователю, сам не является системным агентом, имеет `page.create@1` в текущем наборе прав, `page-builder` активен, а при `spaceId` совпадает пространство и пользователь имеет роль `owner | editor` (без требования `SpaceAgent`). Вместо пересечения с инструментами родителя выдаётся суженный токен ровно с 7 системными инструментами `page.*@1` (`approval: "never"`, `risk: "read"`, строго без `page.create@1`, `doc.*`/очереди `docs`, `space.*`, `fs.*`/`device`, `mcp:*`, `web.fetch`), с `space_access: {read: dataSources, writePrefix: "artifacts/page-builder/{runId}/"}` и `space_role: "agent"` в Space. Прямой запуск `page-builder` без `parentRunId` допускается только при `clientFacing = true` (headless отклоняется с `403 forbidden`).

## Внутренний API

Токен технической учётки с правом `internal:runtime`.

- `POST /internal/v1/runs` `{runId, userId, agentId, version, parentRunId?, spaceId?, threadId?, clientFacing?, dataSources?}` → `{token, expiresAt}`. Каждый путь `dataSources` (до 100 шт.) проверяется по правилам `SpacePath` (`inbox/|docs/|artifacts/`, без `..`, ведущего `/`, управляющих символов и `.derived/`). Отказы: `400 invalid_request`; `403 forbidden` — нет `agent:run`, рекурсия `page-builder`, отсутствие `page.create@1` у родителя, подмена `spaceId` или headless-вызов `page-builder`; `403 user_disabled`; `403 agent_stopped`; `404 not_found` / `version_not_found`; `409 version_not_published`; `409 conflict` — `runId` занят другим запуском или Space архивирован; `429 quota_exceeded` — исчерпана возобновляемая квота пользователя, департамента или тенанта (`{code, message, quota}`).
- `POST /internal/v1/runs/{runId}/renew` `{token}` → новый токен на версии из `token`, права и квоты пересчитаны. Токен принимается до часа после истечения. Отказы — как при выдаче (включая `429 quota_exceeded`), плюс `401` для чужого или поддельного токена.
- `POST /internal/v1/runs/{runId}/upgrade` `{token, version}` → токен для более новой опубликованной версии. Если пользователю недоступен инструмент новой версии — `403 forbidden` с перечнем; при исчерпании квоты — `429 quota_exceeded`; продление прежней версии остаётся возможным.
- `GET /internal/v1/runs/{runId}/permissions?hash=sha256:…` → `{hash, tools}` — набор, выданный с этим хэшем. Набора с таким хэшем нет — `409 permissions_outdated`; другой набор не отдаётся никогда.
- `POST /internal/v1/runs/{runId}/usage` `{stepId, model: {provider, id}, inputTokens, cachedInputTokens?, outputTokens}` → `{unitsCharged, exhausted, quota?, exceeded?}` — синхронное идемпотентное списание взвешенных токен-единиц по `(runId, stepId)` на инициатора запуска, его цепочку отделов и тенант.

## Пример

Подписан учебным ключом; проверяется тестом `src/modules/runs/capability-token-doc.spec.ts`.

```json jwks
{
  "keys": [
    {
      "kty": "EC",
      "x": "NCYM9SbadQ3ZU1l5kTcvteL_70HOiHdWbiuNUnm8tVo",
      "y": "x3tRN-hUqa_nS-XCsKxi0hShcL5LoY9FNj_DQ-oxPRo",
      "crv": "P-256",
      "kid": "capability-example-1",
      "alg": "ES256",
      "use": "sig"
    }
  ]
}
```

```json claims
{
  "iss": "megabrain-cortex",
  "iat": 1796634000,
  "exp": 1796634300,
  "jti": "tok-1",
  "aud": "megabrain-run",
  "sub": "user:42",
  "tenant": "acme",
  "run_id": "run-1",
  "agent": {
    "id": "supplier-monitor",
    "version": 8
  },
  "limits": {
    "maxSteps": 60,
    "maxTokens": 2000000,
    "timeout": "2h"
  },
  "pv": 17,
  "tools": [
    {
      "key": "web.fetch@1",
      "approval": "never",
      "risk": "read"
    },
    {
      "key": "doc.parse@2",
      "approval": "never",
      "risk": "read"
    },
    {
      "key": "mcp:erp/stock.get",
      "approval": "never",
      "risk": "read"
    },
    {
      "key": "mcp:erp/po.create",
      "approval": "always",
      "risk": "irreversible"
    }
  ]
}
```

```text token
eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6ImNhcGFiaWxpdHktZXhhbXBsZS0xIn0.eyJpc3MiOiJtZWdhYnJhaW4tY29ydGV4IiwiaWF0IjoxNzk2NjM0MDAwLCJleHAiOjE3OTY2MzQzMDAsImp0aSI6InRvay0xIiwiYXVkIjoibWVnYWJyYWluLXJ1biIsInN1YiI6InVzZXI6NDIiLCJ0ZW5hbnQiOiJhY21lIiwicnVuX2lkIjoicnVuLTEiLCJhZ2VudCI6eyJpZCI6InN1cHBsaWVyLW1vbml0b3IiLCJ2ZXJzaW9uIjo4fSwibGltaXRzIjp7Im1heFN0ZXBzIjo2MCwibWF4VG9rZW5zIjoyMDAwMDAwLCJ0aW1lb3V0IjoiMmgifSwicHYiOjE3LCJ0b29scyI6W3sia2V5Ijoid2ViLmZldGNoQDEiLCJhcHByb3ZhbCI6Im5ldmVyIiwicmlzayI6InJlYWQifSx7ImtleSI6ImRvYy5wYXJzZUAyIiwiYXBwcm92YWwiOiJuZXZlciIsInJpc2siOiJyZWFkIn0seyJrZXkiOiJtY3A6ZXJwL3N0b2NrLmdldCIsImFwcHJvdmFsIjoibmV2ZXIiLCJyaXNrIjoicmVhZCJ9LHsia2V5IjoibWNwOmVycC9wby5jcmVhdGUiLCJhcHByb3ZhbCI6ImFsd2F5cyIsInJpc2siOiJpcnJldmVyc2libGUifV19.ZwSVrLqZbrNNxX-QbxNN8aZEhrOWnpQPWrDHAlJ_a0gMDe_HVIuCa7Oa3bl0wv_862JLqlBaV42R8zjNk9UrMQ
```
