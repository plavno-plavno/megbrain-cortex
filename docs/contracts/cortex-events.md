# События `mb.cortex.events`

Контракт cortex → megabrain-core. Схема — `CortexEvent` в `@megabrain/contracts/cortex`; поведение — спеки `emergency-shutdown`, `device-registry`, `notification-channels` (stage-1-first-launch).

## Доставка

- Топик `mb.cortex.events` (Redpanda/Kafka), ключ сообщения — клиент: события клиента идут по порядку в одной партиции.
- Событие пишется в outbox в одной транзакции с изменением и публикуется после фиксации с повторами: недоступная шина не мешает операции, событие уйдёт после её восстановления (хотя бы один раз).
- Повторная доставка несёт тот же `id`: потребитель отсекает дубли по нему.
- Содержимое — только идентификаторы: без спек, секретов и персональных данных.

## Общие поля

| Поле | Значение |
|---|---|
| `id` | уникальный идентификатор события (UUID) |
| `type` | тип, см. ниже |
| `time` | время события, ISO 8601 |
| `tenant` | клиент установки |
| `pv` | версия политики клиента после изменения |

## Типы и реакция runtime

### `user.disabled`

Сигнал отмены harness'у, запускам и наблюдениям пользователя (поиск по `tenant` и `owner`). Новые токены cortex уже не выдаёт.

```json event-user.disabled
{
  "id": "0b5c1c7e-1f0a-4f3e-9e0d-6f9a1c2b3d4e",
  "type": "user.disabled",
  "time": "2026-12-08T09:14:03.120Z",
  "tenant": "acme",
  "pv": 57,
  "userId": "user:42"
}
```

### `user.enabled`

Ничего не возобновляется; новые запуски разрешит cortex при выдаче токена.

```json event-user.enabled
{
  "id": "0b5c1c7e-1f0a-4f3e-9e0d-6f9a1c2b3d4e",
  "type": "user.enabled",
  "time": "2026-12-08T09:14:03.120Z",
  "tenant": "acme",
  "pv": 57,
  "userId": "user:42"
}
```

### `user.roles_changed`

Сигнал «права изменились» запускам пользователя: при следующем продлении права пересчитываются.

```json event-user.roles_changed
{
  "id": "0b5c1c7e-1f0a-4f3e-9e0d-6f9a1c2b3d4e",
  "type": "user.roles_changed",
  "time": "2026-12-08T09:14:03.120Z",
  "tenant": "acme",
  "pv": 57,
  "userId": "user:42"
}
```

### `agent.stopped`

Сигнал отмены запускам агента (`tenant`, `agent`).

```json event-agent.stopped
{
  "id": "0b5c1c7e-1f0a-4f3e-9e0d-6f9a1c2b3d4e",
  "type": "agent.stopped",
  "time": "2026-12-08T09:14:03.120Z",
  "tenant": "acme",
  "pv": 57,
  "agentId": "supplier-monitor"
}
```

### `agent.resumed`

Ничего не возобновляется; новые запуски снова разрешены.

```json event-agent.resumed
{
  "id": "0b5c1c7e-1f0a-4f3e-9e0d-6f9a1c2b3d4e",
  "type": "agent.resumed",
  "time": "2026-12-08T09:14:03.120Z",
  "tenant": "acme",
  "pv": 57,
  "agentId": "supplier-monitor"
}
```

### `connection.closed`

Сигнал «права изменились» всем запускам клиента: инструменты подключения снимаются при продлении, воркеры не вызывают закрытое подключение.

```json event-connection.closed
{
  "id": "0b5c1c7e-1f0a-4f3e-9e0d-6f9a1c2b3d4e",
  "type": "connection.closed",
  "time": "2026-12-08T09:14:03.120Z",
  "tenant": "acme",
  "pv": 57,
  "connectionId": "mcp:erp"
}
```

### `connection.opened`

Сигнал «права изменились»: инструменты возвращаются при продлении.

```json event-connection.opened
{
  "id": "0b5c1c7e-1f0a-4f3e-9e0d-6f9a1c2b3d4e",
  "type": "connection.opened",
  "time": "2026-12-08T09:14:03.120Z",
  "tenant": "acme",
  "pv": 57,
  "connectionId": "mcp:erp"
}
```

### `device.revoked`

Шлюз закрывает соединения устройства и отклоняет его токены с `iat` не позже `revokedAt`.

```json event-device.revoked
{
  "id": "0b5c1c7e-1f0a-4f3e-9e0d-6f9a1c2b3d4e",
  "type": "device.revoked",
  "time": "2026-12-08T09:14:03.120Z",
  "tenant": "acme",
  "pv": 57,
  "userId": "user:42",
  "deviceId": "7f1c2a9e-laptop",
  "revokedAt": "2026-12-08T09:14:03.000Z"
}
```

### `user.phone_verification_requested`

Отправить код в WhatsApp; номер и код — `GET /internal/v1/users/{userId}/phone-verifications/{verificationId}`. В событии их нет.

```json event-user.phone_verification_requested
{
  "id": "0b5c1c7e-1f0a-4f3e-9e0d-6f9a1c2b3d4e",
  "type": "user.phone_verification_requested",
  "time": "2026-12-08T09:14:03.120Z",
  "tenant": "acme",
  "pv": 57,
  "userId": "user:42",
  "verificationId": "3b1f6c3e-5a51-4c1e-9d8e-0a7a2b9c4d11"
}
```

### `user.test_notification_requested`

Отправить пробное уведомление во все настроенные каналы пользователя.

```json event-user.test_notification_requested
{
  "id": "0b5c1c7e-1f0a-4f3e-9e0d-6f9a1c2b3d4e",
  "type": "user.test_notification_requested",
  "time": "2026-12-08T09:14:03.120Z",
  "tenant": "acme",
  "pv": 57,
  "userId": "user:42"
}
```

Проверка: `test/e2e/cortex-events-doc.e2e-spec.ts` — каждый пример проходит `CortexEvent`, документ покрывает все типы схемы, события, созданные операциями cortex, проходят схему.
