# Proposal

## Why

Платформа внедряет глобальный сквозной поиск (`workspace-search`) по личным чатам, общим пространствам (Spaces), тредам и файлам/артефактам с мгновенным переходом к найденному элементу. Шлюз `megabrain-core` уже получает список активных Spaces пользователя из Cortex (`GET /internal/v1/users/:userId/spaces`), но сейчас этот ответ возвращает только `id`, `title`, `role` и `status`, из-за чего невозможно искать по `slug` и `description` пространств без дополнительных обращений к пользовательскому API.

## What Changes

- Расширить внутренний эндпоинт `GET /internal/v1/users/:userId/spaces` (`SpacesService.internalListUserSpaces`) аддитивными полями `slug` и `description` (строка, пустая строка по умолчанию) для каждого Space пользователя.
- Зафиксировать инвариант двухуровневой приватности для глобального поиска: Cortex остаётся исключительно контуром метаданных и прав доступа, не хранит и не индексирует тексты сообщений, тредов и файлов.
- Зафиксировать единый контракт фильтрации активных Spaces (`status = 'active'`) и мгновенной инвалидации через события `mb.cortex.events` (`space.member_removed`, `space.archived`, `user.disabled`).
- Обновить контрактную документацию Cortex и добавить e2e-проверку расширенного ответа `GET /internal/v1/users/:userId/spaces`.

### Отложено на следующие этапы

- Поиск по архивным Spaces (`status = 'archived'`) и просмотр их в режиме только чтения.
- Групповое членство в Space через подразделения (`subject_type = 'department'`) при расчёте области поиска.
- Отдельный мультипространственный capability-токен (`space_ids[]`) — на этапе 1 Gateway запрашивает список активных Spaces по техническому токену и фильтрует индекс в `megabrain-core` напрямую.
- Индексация каталога агентов или пользователей директории в глобальном поиске клиента.

## Capabilities

### New Capabilities
- `workspace-search-metadata`: предоставление метаданных Spaces (`slug`, `description`, `title`, `role`, `status`) внутреннему контуру runtime для глобального поиска при строгом сохранении границы приватности Cortex.

### Modified Capabilities
- (нет — изменения в существующих спецификациях `openspec/specs/` не требуются)

## Impact

- `src/modules/spaces/spaces.service.ts` (`internalListUserSpaces`)
- `test/e2e/spaces-internal.e2e-spec.ts`
- `docs/concept/megabrain-cortex-concept.md` (уточнение контракта метаданных Spaces и границы приватности поиска)
- Смежные изменения: `megabrain-core` (`workspace-search` — единый серверный индекс в Postgres и WS-протокол) и `megabrain-client` (`workspace-search` — палитра `Cmd/Ctrl+K` и навигация к результатам).
