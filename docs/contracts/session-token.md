# Сессионный токен cortex

Контракт для megabrain-core (шлюз, `client-gateway`) и megabrain-client. Схема claims — `SessionTokenClaims` в `@megabrain/contracts/cortex`; поведение — спека `identity-access` (stage-1-first-launch), требования «Сессионный токен», «Обновление сессионного токена», «Контакты пользователя для уведомлений».

## Формат

JWT, подпись **ES256** (P-256), в заголовке `kid` ключа назначения `session`. Срок жизни по умолчанию 1 час (`CORTEX_SESSION_TOKEN_TTL_SEC`).

| Claim | Значение |
|---|---|
| `iss` | адрес cortex (`CORTEX_ISSUER`) |
| `aud` | всегда `megabrain-session` |
| `iat`, `exp` | секунды Unix |
| `jti` | уникальный идентификатор токена |
| `sub` | пользователь, `user:{id}` |
| `tenant` | клиент установки; одно значение на установку, из запроса не берётся |
| `roles` | имена ролей пользователя, по алфавиту |
| `pv` | версия политики клиента на момент выдачи; шлюз и runtime сравнивают её с текущей |
| `sid` | сессия cortex; отзыв сессии делает токен недействительным при обновлении |
| `device_id` | устройство, с которого выполнен вход (только после регистрации устройства) |

Контактов пользователя (почта, телефон, ящик) в токене нет.

## Открытые ключи

`GET /.well-known/jwks.json` — без авторизации, кэш 60 секунд. Ключи назначений `session` и `capability` публикуются вместе; проверяющий выбирает ключ по `kid` и обязан проверить `aud`. После смены ключа прежний остаётся в наборе, пока не истекут подписанные им токены.

## Проверка токена

1. Найти в JWKS ключ с `kid` из заголовка; нет ключа — перечитать JWKS один раз, затем отказ.
2. Проверить подпись ES256, `aud = megabrain-session`, `exp` (допуск часов — 30 с), `iss`.
3. Для устройства: токен с `iat` не позже времени отзыва устройства отклоняется (событие `device.revoked`).

## Обновление

`POST /oauth/token` с `grant_type=refresh_token`, `refresh_token`, `client_id`, `device_id` (для токена устройства). Ответ — новый сессионный токен с актуальными ролями и версией политики, новый refresh-токен и политика устройства. Отказы: `401` — сессия отозвана или пользователь отключён; `403 {code: "device_revoked"}` — устройство отозвано.

## Контакты для уведомлений (внутренний API)

`GET /internal/v1/users/{userId}/contacts` с токеном технической учётки с правом `internal:runtime` → `UserContacts`: `{email, phone, preferredChannel, mailbox}`. Пользовательский сессионный токен здесь не принимается (`401`). Подробности мастера уведомлений — change `notification-setup-wizard`.

## Пример

Пример подписан учебным ключом и проверяется тестом `src/modules/auth/session-token-doc.spec.ts`.

JWKS:

```json jwks
{
  "keys": [
    {
      "kty": "EC",
      "x": "VEtuIlnOXThnvYboK6eYO7EnxqtcdH6o5RauvcYbhrQ",
      "y": "4O0bPs-bf4MEc7qZXI4ndmhsjHLEqNGjsdOAd2mbchk",
      "crv": "P-256",
      "kid": "session-example-1",
      "alg": "ES256",
      "use": "sig"
    }
  ]
}
```

Claims:

```json claims
{
  "iss": "https://cortex.acme.example",
  "iat": 1796688000,
  "exp": 1796691600,
  "jti": "7c1d1d0e-3f5e-4a7e-9a51-0f6d2b3c4e5f",
  "aud": "megabrain-session",
  "sub": "user:42",
  "tenant": "acme",
  "roles": [
    "employee"
  ],
  "pv": 3,
  "sid": "118",
  "device_id": "dev-6f2a"
}
```

Токен:

```text token
eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6InNlc3Npb24tZXhhbXBsZS0xIn0.eyJpc3MiOiJodHRwczovL2NvcnRleC5hY21lLmV4YW1wbGUiLCJpYXQiOjE3OTY2ODgwMDAsImV4cCI6MTc5NjY5MTYwMCwianRpIjoiN2MxZDFkMGUtM2Y1ZS00YTdlLTlhNTEtMGY2ZDJiM2M0ZTVmIiwiYXVkIjoibWVnYWJyYWluLXNlc3Npb24iLCJzdWIiOiJ1c2VyOjQyIiwidGVuYW50IjoiYWNtZSIsInJvbGVzIjpbImVtcGxveWVlIl0sInB2IjozLCJzaWQiOiIxMTgiLCJkZXZpY2VfaWQiOiJkZXYtNmYyYSJ9.plwAgJ0VnV5znAe1YYJR8VCepFIvs5pKabeQ6n9Rh4YXuwrZkcqUSFB2T_zNOYdjM_eQTCxiqcqI4IgkIe7a4A
```
