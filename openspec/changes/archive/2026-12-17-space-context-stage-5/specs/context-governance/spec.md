# Spec Delta: context-governance

## Purpose

Определяет контур управления корпоративными контекстами в Cortex: права `admin:contexts:read`/`curate`, встроенную роль `context-curator`, subtree-ограничение для `unit-head`, metadata-only прокси `/api/v1/admin/contexts/*` к `@megabrain/space` (без контента), аудит операций курации, политику данных `context_policy` в `tenant_policy` и раздел `/contexts` в Admin Console (концепт контекстов 4, 6, 11, 12).

## ADDED Requirements

### Requirement: Кураторские права (`admin:contexts:*`), роль `context-curator` и subtree-изоляция `unit-head`
Система SHALL объявить права `admin:contexts:read` и `admin:contexts:curate`, зарегистрировать новый контроллер в `PermissionReflectionService`, добавить встроенную роль `context-curator` и расширить `unit-head` курацией строго в пределах своего поддерева департаментов (`UserScopeService`). `unit-head` MUST NOT управлять контекстами уровня `company` или чужих департаментов (концепт контекстов 6, 12).

#### Scenario: Руководитель отдела (`unit-head`) курирует только своё поддерево
- **WHEN** пользователь с ролью `unit-head` в департаменте `4` (поддерево `[4, 12]`) курирует контекст `dept:12` через `PATCH /api/v1/admin/contexts/:id`
- **THEN** запрос выполняется успешно и записывается в `audit_record`
- **WHEN** тот же `unit-head` пытается курировать `company:acme` или `dept:99` вне своего поддерева
- **THEN** Cortex отклоняет запрос с `403`

#### Scenario: Регистрация прав в каталоге ролей и наследование `client-admin`
- **WHEN** выполняются сиды прав и ролей и консоль запрашивает `GET /api/v1/admin/permission-catalog`
- **THEN** права `admin:contexts:read` и `admin:contexts:curate` присутствуют в каталоге с локализованным названием раздела, роль `context-curator` создана, а `client-admin` автоматически наследует `admin:contexts:*`

### Requirement: Metadata-only API `/api/v1/admin/contexts/*`, аудит курации и политика `context_policy`
`ContextsAdminController` SHALL проксировать операции списка, создания org-контекстов, курации (`verified`, `sensitivity`, `expiresAt`, `rules`, `archived`), публикации вверх (`promote`) и отзыва шарингов к `@megabrain/space` (`cortex.space`) исключительно по метаданным, записывая каждую мутацию в `audit_record`. Таблица `tenant_policy` SHALL хранить `context_policy jsonb` (управляется через `GET/PUT /api/v1/policy`) (концепт контекстов 4, 6, 10, 12).

#### Scenario: Курация и аудит без хранения контента документов в Cortex
- **WHEN** куратор отмечает контекст или источник как `verified: true`, `sensitivity: "confidential"` и задаёт `expiresAt`
- **THEN** Cortex вызывает служебный metadata-only эндпоинт `@megabrain/space` и записывает `audit_record` (`context.curated` или `context.source_curated`) с актором, `subjectId` и изменёнными флагами без текста документов

#### Scenario: Обновление политики данных `context_policy` в `tenant_policy`
- **WHEN** администратор обновляет `contextPolicy` (`blockConfidentialWithExternalTools`, `defaultSensitivity`, `allowDepartmentPublishByUnitHead`, `defaultExpirationDays`) через `PUT /api/v1/policy`
- **THEN** политика сохраняется в `tenant_policy.context_policy`, увеличивается `pv`, пишется аудит `policy.updated` и в outbox `mb.cortex.events` ставится событие `policy.context_updated`

### Requirement: Раздел `/contexts` в Cortex Admin Console (9 языков + RTL)
Admin Console SHALL предоставлять верхнеуровневый раздел `/contexts` (видимый при наличии `admin:contexts:read`), позволяющий просматривать корпоративные/департаментные/пространственные контексты и истекающие источники, создавать org-контексты с выбором департамента, управлять `Verified`/`sensitivity`/`expires_at`, отзывать шаринги и редактировать `context_policy` без отображения текстов документов и ML-жаргона (концепт контекстов 11, 12).

#### Scenario: Создание и верификация контекста Департамента в `/contexts`
- **WHEN** администратор открывает `/contexts`, создаёт контекст для департамента «Продажи», включает бейдж `Verified`, задаёт `expires_at` и сохраняет политику данных
- **THEN** интерфейс обновляет список через `/api/admin/contexts`, отображает бейдж `Verified` и срок актуальности, а новые ключи переведены во всех 9 словарях консоли
