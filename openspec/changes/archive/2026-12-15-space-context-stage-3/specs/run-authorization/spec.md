# Spec Delta: run-authorization

## ADDED Requirements

### Requirement: Политика согласования для автоподключаемых write-инструментов контекста (`context.save@1`, `context.share@1`)
При автоподключении инструментов `autoAttach = 'client-facing'` в клиентский запуск (`resolveClientFacing === true`) система SHALL назначать `approval` по классу риска (`read` → `'never'`, `write` → `'always'`), а для `context.share@1` MUST безусловно фиксировать `approval = 'always'` без ослабления из `AgentSpec`. Фоновые запуски и `page-builder` MUST NOT получать эти инструменты (концепт контекстов 9.2, 10; концепт cortex 5).

#### Scenario: Выдача токена полномочий для клиентского запуска с `context.save@1` и `context.share@1`
- **WHEN** runtime запрашивает токен для личного `harness` или агента в Space (`clientFacing = true`)
- **THEN** токен содержит `context.search@1`, `context.read@1`, `context.list@1` с `risk = 'read', approval = 'never'` и `context.save@1`, `context.share@1` с `risk = 'write', approval = 'always'`

#### Scenario: Попытка ослабить `approval` для `context.share@1` в спеке агента
- **WHEN** `AgentSpec` клиентского агента явно объявляет `context.share@1` с `approval: 'never'` или `'once'`
- **THEN** в выданном токене полномочий `context.share@1` всё равно имеет `approval = 'always'` и `risk = 'write'`

#### Scenario: Изоляция фоновых запусков и `page-builder`
- **WHEN** runtime запрашивает токен для фонового запуска (`clientFacing = false`) или системного агента `page-builder`
- **THEN** ни `context.save@1`, ни `context.share@1` не попадают в выданный токен полномочий
