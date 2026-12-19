# Spec Delta

## ADDED Requirements

### Requirement: Ранний возврат при пустых refs, однозапросные предки департамента и кэш ключей
Авторизация запуска SHALL немедленно возвращать пустой список при `refs.length === 0` без сканирования таблиц инструментов, загружать `Department.ancestors` одним запросом, кэшировать `KeyObject`/PEM в `KeysService` и не дублировать чтение `AgentVersion`, `permissionsOfUser` и `tenantPolicy` в рамках одной транзакции (концепт cortex 5, 10.2; аудит 1.2).

#### Scenario: Пустой список refs не вызывает сканирование таблиц инструментов
- **WHEN** `ToolsService.check([])` или `ConnectionsService.check([])` вызывается при авторизации агента без встроенных или без MCP-инструментов
- **THEN** метод немедленно возвращает `[]` без единого обращения к репозиториям `BuiltinTool` и `ConnectionTool`

#### Scenario: Однозапросное получение цепочки предков департамента и отсутствие повторных чтений
- **WHEN** `RunsService` выполняет `authorize` / `renew` / `upgrade` для пользователя, состоящего в департаменте с `ancestors = [1, 4, 12]`
- **THEN** цепочка `dept_ancestors` загружается за один SQL-запрос (`SELECT d.ancestors FROM "user" u JOIN departments d ...`), а `AgentVersion`, `permissionsOfUser` и `tenantPolicy` читаются не более одного раза за вызов при сохранении идентичного содержимого capability-токена

#### Scenario: Кэширование KeyObject и PEM в KeysService с очисткой при ротации
- **WHEN** `KeysService.sign`, `verify` или `publicKeyFor` вызываются повторно для одного `kid`, а затем выполняется `KeysService.rotate`
- **THEN** повторные вызовы переиспользуют закэшированные `KeyObject`/PEM без повторной расшифровки AES-GCM и вызова `createPublicKey`/`export`, а после ротации кэш очищается и новый активный ключ сразу используется для подписи
