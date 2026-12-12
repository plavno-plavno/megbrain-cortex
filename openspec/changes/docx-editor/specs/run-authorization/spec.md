# run-authorization Delta Specification

## ADDED Requirements

### Requirement: Обобщённое автоподключение платформенных инструментов для клиентских запусков
При выдаче, продлении и обновлении токена полномочий для клиентского запуска несистемного агента система SHALL автоматически включать все активные платформенные инструменты реестра с признаком `autoAttach = client-facing` (включая `doc.create@1`, `doc.read@1`, `doc.edit@1` и `page.create@1`) с `approval = never`, `risk = read` и проверкой `deniedTools` политики клиента (концепт cortex 4.3, 5, 6.6; концепт megabrain2 11.5.2 (новый)).

#### Scenario: Автоподключение doc.*@1 и page.create@1 на клиентских запусках
- **WHEN** runtime запрашивает токен для личного `harness`, клиентского агента каталога (`clientFacing = true`) или агента в треде Space (`spaceId` задан, `clientFacing` не `false`) без упоминания `doc.*@1` в спеке и без прав `tool:use:doc.*`
- **THEN** эффективный набор инструментов токена содержит `doc.create@1`, `doc.read@1` и `doc.edit@1` с `approval = never` и `risk = read` без дубликатов и без добавления записей в `can_run_agents`
- **AND** при активном `page-builder` токен также содержит `page.create@1` и `page-builder` в `can_run_agents`

#### Scenario: Независимость doc.*@1 от экстренной остановки page-builder
- **WHEN** системный агент `page-builder` остановлен экстренным отключением, а клиентский запуск получает или продлевает токен полномочий
- **THEN** `page.create@1` и `page-builder` в `can_run_agents` отсутствуют в токене
- **AND** `doc.create@1`, `doc.read@1` и `doc.edit@1` остаются в эффективном наборе инструментов токена

#### Scenario: Исключение фоновых, headless, CI запусков и системных агентов
- **WHEN** runtime запрашивает токен для фонового наблюдения, CI или headless-запуска (`clientFacing = false` либо обычный агент каталога без `clientFacing = true` и без `spaceId`) либо для системного агента `page-builder`
- **THEN** `doc.create@1`, `doc.read@1` и `doc.edit@1` отсутствуют в правах этого запуска

#### Scenario: Учёт политики клиента и сохранение clientFacing при продлении и обновлении версии
- **WHEN** клиентский запуск продлевает токен или обновляет версию агента, либо инструмент с `autoAttach = client-facing` присутствует в `deniedTools` политики клиента
- **THEN** пересчёт прав использует сохранённый флаг `clientFacing`, исключает запрещённые политикой инструменты и не создаёт дубликатов, если инструмент явно упомянут в спеке агента

### Requirement: Контроль ролей Space для инструментов работы с DOCX
В совместных пространствах Space система MUST допускать авторизацию клиентских запусков с инструментами `doc.create@1`, `doc.read@1` и `doc.edit@1` только для активных участников с ролью `owner` или `editor`, отклоняя запросы от имени роли `viewer` и для архивированных пространств (концепт cortex 4.3, 5, 6.6; концепт megabrain2 11.5.2 (новый)).

#### Scenario: Успешная авторизация запуска с doc.*@1 для owner и editor в Space
- **WHEN** участник активного Space с ролью `owner` или `editor` инициирует клиентский запуск агента в треде Space
- **THEN** cortex выдаёт токен с `space_id = "shared:{spaceId}"`, `space_role` равным `owner` или `editor` и автоподключёнными `doc.create@1`, `doc.read@1` и `doc.edit@1`

#### Scenario: Отказ роли viewer в авторизации запуска в Space
- **WHEN** runtime запрашивает выдачу или продление токена запуска в Space от имени участника с ролью `viewer` либо пользователя, не состоящего в пространстве
- **THEN** cortex отказывает с кодом `403 forbidden`, исключая выполнение `doc.create@1` и `doc.edit@1` от имени `viewer`
