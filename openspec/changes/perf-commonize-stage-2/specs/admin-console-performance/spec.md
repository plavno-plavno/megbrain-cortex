# Spec Delta

## Purpose

Определяет производительность клиентского бандла и надёжность серверного BFF-прокси Admin Console (`admin/`): ленивую загрузку разделов и тяжёлых редакторов, устранение многомегабайтного импорта `simple-icons`, `optimizePackageImports`, single-flight обновление `refresh_token` и потоковое проксирование с таймаутом в `/api/[...path]` (концепт cortex 12, 13; аудит 1.4).

## ADDED Requirements

### Requirement: Ленивая загрузка разделов Admin Console, JsonEditor и замена полного импорта simple-icons
Admin Console SHALL лениво подгружать через `next/dynamic` все 9 разделов в `console.tsx` и редактор `JsonEditor` (CodeMirror), заменить полный `import('simple-icons')` в `mcp-wizard.tsx` на компактную карту брендов или серверный endpoint иконок и включить `optimizePackageImports` в `next.config.mjs` (концепт cortex 12; аудит 1.4).

#### Scenario: Стартовый чанк console.tsx не включает неактивные разделы и CodeMirror
- **WHEN** собирается production-бандл Admin Console (`next build`) и администратор открывает стартовый раздел
- **THEN** все 9 разделов (`users`, `roles`, `agents`, `tools`, `databases`, `departments`, `audit`, `spaces`, `contexts`) вынесены в отдельные динамические чанки `next/dynamic`, а `JsonEditor` (CodeMirror) загружается только при переключении редактора роли в режим `JSON`

#### Scenario: Замена полного импорта simple-icons в mcp-wizard.tsx
- **WHEN** администратор открывает каталог официальных MCP-серверов в `mcp-wizard.tsx`
- **THEN** брендовые иконки официальных серверов разрешаются из компактной курируемой карты (или серверного endpoint иконок) без бандлинга ~3 000 SVG-путей `simple-icons`, с сохранением фоллбэка на иконку реестра Cortex и буквенный инициал

#### Scenario: Включение optimizePackageImports в next.config.mjs
- **WHEN** выполняется сборка Admin Console
- **THEN** конфигурация `admin/next.config.mjs` включает `experimental.optimizePackageImports` для `lucide-react` и `radix-ui` при сохранении `output: "standalone"`

### Requirement: Single-flight обновление refresh-токена и потоковое проксирование /api/[...path]
Серверный прокси `admin/app/api/[...path]` SHALL выполнять обновление истёкшего `refresh_token` через single-flight блокировку в `admin/lib/server/session.ts` без гонки параллельных запросов, задавать таймаут upstream-запросов и передавать тело ответа потоком без буферизации всего `arrayBuffer` (концепт cortex 12, 13; аудит 1.4).

#### Scenario: Параллельные запросы при истекающем access-токене выполняют ровно один refresh
- **WHEN** 5 параллельных запросов к `/api/[...path]` приходят с одной сессией, у которой `exp - Date.now() < 30_000`
- **THEN** `session.ts` выполняет ровно один запрос `POST /oauth/token` (`grant_type: refresh_token`), все 5 запросов получают обновлённый `access_token` и обновлённую `HttpOnly` cookie без ложного разлогина из-за ротации refresh-токена

#### Scenario: Завершение прокси с 504 при таймауте upstream Cortex
- **WHEN** upstream-запрос из `/api/[...path]` или `tokenRequest` к Cortex превышает настроенный таймаут
- **THEN** запрос прерывается через `AbortSignal.timeout(...)`, и прокси возвращает структурированный JSON-ответ с HTTP `504` без зависания соединения и без сброса валидной сессии

#### Scenario: Потоковая передача ответа upstream без полной буферизации в памяти
- **WHEN** `/api/[...path]` проксирует JSON-ответ или бинарную иконку от Cortex
- **THEN** `NextResponse` передаёт `upstream.body` потоком с сохранением заголовков `content-type`, `cache-control`, `content-security-policy`, `x-content-type-options` и очисткой cookie при `401` без вызова `await upstream.arrayBuffer()`
