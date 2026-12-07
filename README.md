# megabrain-cortex

Управляющий контур megabrain2: вход сотрудников через SSO клиента, роли и права, ключи подписи и JWKS, реестры инструментов и подключений, каталог агентов, права запуска, регистрация устройств, подготовка пользователей, аварийная остановка, аудит.

Ответвление [nova](https://github.com/plavno-plavno/p.nova) (`main`, 41bc2f6): NestJS 11, Fastify, TypeORM 0.3, только Postgres. Из nova оставлены модули `auth`, `session`, `users`, `role`, `permission`, `organizations`, `departments`, `statuses`, `mail`, `mailer`, `twofa`, `forgot`. Магазин, платежи, канбан, календарь, AI, векторы, виджеты, формы, лиды, финансы, файлы, `mcp-servers`, `scim`, вход через соцсети и регистрация по e-mail удалены. Решения и требования: `openspec/changes/stage-1-first-launch/`.

## Локальный запуск

Нужны Node.js 22 и выше, Docker и запущенный стенд megabrain-core (`megabrain-core/infra/stand`: Postgres, Redis, Mailpit, Temporal, Redpanda).

1. Создать базы cortex в Postgres стенда (один раз):

   ```bash
   docker exec megabrain-stand-postgres-1 psql -U temporal -d postgres -c "CREATE DATABASE cortex" -c "CREATE DATABASE cortex_test"
   ```

2. Окружение: скопировать `env.example` в `.env` и заполнить пустые значения:
   - `DATABASE_PASSWORD` — `POSTGRES_PASSWORD` из `.env` стенда;
   - `AUTH_JWT_SECRET`, `AUTH_REFRESH_SECRET` — `openssl rand -hex 32`;
   - `CORTEX_OPERATOR_PASSWORD` — пароль оператора платформы.

   Файл `.env` в git не попадает.

3. Зависимости, схема, сиды, запуск:

   ```bash
   npm ci
   npm run migration:run
   npm run seed:run      # статусы, права, роли, организация клиента, оператор платформы
   npm run build && npm run start:prod   # или npm run start:dev
   ```

   Сервис слушает `APP_HOST:APP_PORT` (по умолчанию `127.0.0.1:3100`). Пользовательский API — под `/api/v1`, Swagger — `/docs`.

4. Проверка: вход оператора.

   ```bash
   curl -s -X POST http://127.0.0.1:3100/api/v1/auth/email/login \
     -H 'content-type: application/json' \
     -d '{"email":"operator@megabrain.local","password":"<CORTEX_OPERATOR_PASSWORD>"}'
   ```

## Переменные окружения

Полный список с пояснениями — `env.example`. Основные:

| Переменная | Назначение |
|---|---|
| `APP_HOST`, `APP_PORT`, `API_PREFIX` | Адрес HTTP-сервера и префикс пользовательского API |
| `CORTEX_TENANT`, `CORTEX_ORGANIZATION_NAME` | Клиент установки (один на установку) |
| `CORTEX_OPERATOR_EMAIL`, `CORTEX_OPERATOR_PASSWORD` | Оператор платформы — единственный локальный вход |
| `CORTEX_CORS_ORIGINS` | Разрешённые origin браузера; по умолчанию никакие |
| `DATABASE_*` | Postgres; `DATABASE_TEST_NAME` — база e2e-тестов |
| `REDIS_HOST` | Redis |
| `MAIL_*` | SMTP (на стенде — Mailpit) |
| `AUTH_*` | Секреты и сроки токенов локального входа nova |

## Тесты

```bash
npm test          # модульные тесты (src/**/*.spec.ts)
npm run test:e2e  # e2e: приложение в процессе, база DATABASE_TEST_NAME пересоздаётся, применяются миграции и сиды
npm run lint
```
