# Устройства: регистрация, политика, отзыв

Контракт cortex ↔ megabrain-client и megabrain-core. Поведение — спека `device-registry` (stage-1-first-launch). Пример регистрации выполняет тест `test/e2e/cortex-events-doc.e2e-spec.ts`.

## Регистрация при входе

`POST /api/v1/me/devices` с сессионным токеном пользователя. `deviceId` генерирует клиент один раз на установку приложения.

```json register-request
{ "deviceId": "7f1c2a9e-laptop", "name": "Ноутбук", "platform": "darwin" }
```

Ответ `200` — устройство, сессия устройства (токен с claim `device_id`) и политика устройства:

```json register-response
{
  "device": { "deviceId": "7f1c2a9e-laptop", "status": "active" },
  "session": { "access_token": "…", "refresh_token": "…", "token_type": "Bearer", "expires_in": 3600 },
  "policy": { "allowRoots": true, "allowWrite": false, "uploadFileTypes": ["csv", "docx", "md", "pdf", "pptx", "txt", "xlsx"] }
}
```

- Повторная регистрация тем же пользователем — то же устройство (имя обновляется).
- Чужой `deviceId` — `409 {"code": "device_conflict"}` без сведений о владельце.
- Отозванный `deviceId` заново не регистрируется — `403 {"code": "device_revoked"}`.
- Неполные данные — `400 {"code": "invalid_request"}`.

## Обновление токена

`POST /oauth/token` с `grant_type=refresh_token`, `refresh_token`, `client_id` и `device_id`. Ответ несёт новую политику устройства. Другой `device_id`, чем у сессии, — отказ; отозванное устройство — `403 {"code": "device_revoked"}`.

## Политика устройства

Поля роли: `allowRoots` (можно открывать папки), `allowWrite`, `uploadFileTypes` (расширения без точки, `*` — любые). При нескольких ролях — наиболее разрешающее сочетание: `allowRoots` и `allowWrite` — «или», типы файлов — объединение. Политика отдаётся во входе и обновлении, в токен не кладётся.

## Список, отзыв, восстановление

- `GET /api/v1/me/devices` — свои устройства.
- `GET /api/v1/devices?userId=&status=` — администратору (`admin:devices:read`).
- `POST /api/v1/devices/{deviceId}/revoke` `{"reason": "…"}` (`admin:devices:revoke`): статус «отозвано», сессии устройства отозваны, событие `device.revoked` (см. `cortex-events.md`), запись в журнале аудита.
- `POST /api/v1/devices/{deviceId}/restore` (`admin:devices:restore`): устройство снова активно; новые токены выпускаются строго позже времени отзыва.
- Отключение пользователя отзывает все его устройства.
