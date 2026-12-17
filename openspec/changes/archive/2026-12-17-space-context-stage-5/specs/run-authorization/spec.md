# Spec Delta: run-authorization

## ADDED Requirements

### Requirement: Передача `context_policy`, `has_external_tools` и `dept_ancestors` в токенах и служебных эндпоинтах
`RunsService.issue` SHALL включать `context_policy` и `has_external_tools` в `CapabilityTokenClaims` (включая режим `tools_hash`), `SpacesService.internalGetMember` — `context_policy` в `SpaceTokenClaims`, а `SessionTokenService.issue` — `dept_ancestors` в `SessionTokenClaims`. Cortex SHALL также предоставлять `GET /internal/v1/policy/context` и `GET /internal/v1/departments` (концепт контекстов 6, 10, 12).

#### Scenario: Выдача токена с `tools_hash` сохраняет `has_external_tools` и `context_policy`
- **WHEN** у запуска большой набор инструментов (выдаётся `tools_hash`), среди которых есть MCP-инструмент класса `external`
- **THEN** выданный capability-токен содержит `has_external_tools: true` и `context_policy` из `tenant_policy`, позволяя `@megabrain/space` фильтровать `confidential`-источники локально без дополнительного запроса в Cortex

#### Scenario: Служебный список департаментов и `dept_ancestors` в сессионном токене
- **WHEN** пользователь из отдела `[1, 7]` проходит вход или runtime вызывает `GET /internal/v1/departments`
- **THEN** сессионный токен содержит `dept_ancestors: [1, 7]`, а `/internal/v1/departments` возвращает `[{ id, name, parentId, ancestors }]` для отображения названий отделов в `<ContextBar>`
