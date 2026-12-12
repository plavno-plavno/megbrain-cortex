# Design

## Context

См. `proposal.md` (раздел Why). Глобальный поиск `workspace-search` реализован как единый серверный индекс в `megabrain-core` (Postgres БД `megabrain`), изолированный по `tenant` и `scope` (`personal:{userId}` и `shared:{spaceId}`). Gateway уже вызывает `GET /internal/v1/users/:userId/spaces` для определения списка Spaces пользователя; сейчас SQL-запрос в `SpacesService.internalListUserSpaces` (`src/modules/spaces/spaces.service.ts`) выбирает только `s.id, s.title, sm.role, s.status`.

## Goals / Non-Goals

**Goals:**
- Аддитивно вернуть `s.slug` и `COALESCE(s.description, '') AS description` в `GET /internal/v1/users/:userId/spaces` без новых таблиц и миграций.
- Сохранить строгую границу контроля доступа и приватности: Cortex остаётся источником правды только для метаданных Spaces, ролей и мгновенного отзыва (`mb.cortex.events`).

**Non-Goals:**
- Хранение поискового индекса, сообщений или текстов файлов в БД Cortex.
- Введение отдельного мультипространственного JWT-токена на этапе 1.
- Фильтрация `status = 'active'` на уровне самого `GET /internal/v1/users/:userId/spaces` (остаётся на стороне runtime, чтобы не ломать существующих потребителей, ожидающих видеть статус архивного Space).

## Decisions

### 1. Аддитивное расширение существующего внутреннего маршрута вместо нового эндпоинта
- **Решение:** Расширить `SELECT` в `SpacesService.internalListUserSpaces` полями `s."slug"` и `COALESCE(s."description", '') AS "description"`.
- **Почему:** Таблица `space` уже содержит обе колонки (`1797100000000-CollaborativeSpaces.ts`), запрос не требует дополнительных `JOIN` или миграций, а расширение полностью обратно совместимо для всех существующих клиентов.
- **Альтернатива:** Отдельный маршрут `/internal/v1/users/:userId/searchable-spaces` — отклонён как избыточное дублирование.

### 2. Нулевая индексация контента в Cortex
- **Решение:** Вся полнотекстовая и триграммная индексация остаётся в `megabrain-core` (`search_documents`). Cortex не получает поисковых запросов пользователя и не хранит текст.
- **Почему:** Гарантирует соблюдение двухуровневой модели приватности (`megabrain-spaces-concept.md` §8.2) и архитектурного принципа «Cortex принимает решения, runtime исполняет».

## Risks / Trade-offs

- **Устаревание переименованного Space в кэше Gateway** → Gateway кэширует `listUserSpaces` с коротким TTL (≤ 60 с) и немедленно сбрасывает кэш по событиям `space.member_removed`, `space.archived`, `user.disabled`.
- **Изменение описания Space без события отзыва** → допустимо кратковременное (≤ 60 с) обновление кэша, при этом права доступа никогда не ослабляются.
