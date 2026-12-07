# Design

## Context

Уведомления доставляет megabrain-core (спека core `notifications`): в подключённый клиент, а при закрытом клиенте — по внешнему каналу из профиля пользователя в cortex. Профиль сейчас: e-mail из SSO, необязательный номер (только проверка формата) и канал. Этот change добавляет подключение ящика и подтверждение номера и мастер в клиенте.

## Decisions

### 1. Почта: OAuth в ящик пользователя, письмо самому себе

Пользователь выбирает Gmail или Outlook и входит в свой ящик в системном браузере. cortex — OAuth-клиент Google и Microsoft (authorization code + PKCE S256, `state` в Redis, как у входа через SSO). Области: Google — `openid email https://www.googleapis.com/auth/gmail.send`; Microsoft — `openid email offline_access https://graph.microsoft.com/Mail.Send`, tenant `common`. Письмо-уведомление core отправляет от имени ящика на тот же адрес — оно приходит во «Входящие» как письмо самому себе и не зависит от SMTP установки.

Отвергнуто: ввод произвольного адреса с подтверждением кодом — заказчик выбрал вход в аккаунт.

### 2. Токены ящика — только в cortex и vault

Refresh-токен хранится в vault (OpenBao, KV `megabrain/mail/{userId}`), в БД — только ссылка, провайдер, адрес и состояние. megabrain-core получает короткоживущий токен доступа по внутреннему API `GET /internal/v1/users/{userId}/mailbox-token` (техническая учётка `internal:runtime`): cortex обновляет его по refresh-токену. Отказ провайдера при обновлении (`invalid_grant`) переводит ящик в состояние «требуется повторный вход», core в этом случае откатывается на SMTP, а клиент показывает предупреждение.

### 3. Подтверждение номера WhatsApp

`POST /api/v1/me/phone/verification {phone}` создаёт проверку: 6-значный код, в Redis — хеш кода, номер и счётчик попыток, срок 10 минут; не чаще раза в 60 с на пользователя. cortex публикует в outbox событие `user.phone_verification_requested {userId, verificationId}` — без номера и кода (контакты не попадают в события). megabrain-core по событию запрашивает `GET /internal/v1/users/{userId}/phone-verifications/{verificationId}` → `{phone, code}` и отправляет код шаблоном WhatsApp. `POST /api/v1/me/phone/verification/confirm {verificationId, code}` — при совпадении номер сохраняется как подтверждённый; 5 неверных попыток закрывают проверку. Прямое сохранение номера через `PUT /me/notifications` больше не принимается.

### 4. Мастер в клиенте

Раздел «Уведомления» становится мастером: шаг «Куда присылать?» (плитки WhatsApp, Почта, Только в приложении) → для почты: Gmail / Outlook → «Войти через Google/Microsoft» (браузер) → ожидание с опросом состояния → готово; для WhatsApp: номер → код из шести клеток → готово. Финальный шаг предлагает пробное уведомление (`POST /api/v1/me/notifications/test` → событие для core). Значки — собственные плитки в цветах сервисов с нейтральными пиктограммами, без копирования логотипов. Пока внешний канал не настроен, пустой диалог показывает приглашение пройти мастер.

### 5. Без настроек провайдеров

Вариант Gmail доступен, только если в установке заданы `CORTEX_GOOGLE_CLIENT_ID/SECRET`, Outlook — `CORTEX_MICROSOFT_CLIENT_ID/SECRET`. Профиль отдаёт клиенту список доступных провайдеров. Для тестов и стенда — тестовый провайдер в духе `test/utils/test-idp.ts`, отдающий оба вида токенов.

## Risks / Trade-offs

- Область Gmail `gmail.send` — чувствительная: без проверки приложения Google вход доступен только тестовым пользователям проекта Google Cloud.
- Письмо самому себе может попасть в «Промоакции»/«Другие» — мастер подсказывает, как пометить отправителя.
- Код WhatsApp в продакшене требует утверждённого шаблона категории «аутентификация».

## Настройки установки

| Переменная | Назначение |
|---|---|
| `CORTEX_VAULT_ADDR`, `CORTEX_VAULT_TOKEN`, `CORTEX_VAULT_MOUNT` (по умолчанию `secret`) | хранилище refresh-токенов; без него подключение почты недоступно |
| `CORTEX_GOOGLE_CLIENT_ID`, `CORTEX_GOOGLE_CLIENT_SECRET` | приложение Google Cloud (Gmail API); адрес возврата `{CORTEX_PUBLIC_URL}/oauth/mailbox/google/callback` |
| `CORTEX_MICROSOFT_CLIENT_ID`, `CORTEX_MICROSOFT_CLIENT_SECRET`, `CORTEX_MICROSOFT_AUTHORITY` (по умолчанию `…/common`) | приложение Microsoft Entra (Graph `Mail.Send`); адрес возврата `{CORTEX_PUBLIC_URL}/oauth/mailbox/microsoft/callback` |
| `CORTEX_GOOGLE_AUTHORIZE_URL`, `CORTEX_GOOGLE_TOKEN_URL` | только для тестов и стенда: тестовый провайдер вместо Google |

Секреты приложений хранятся только в окружении установки, в репозиторий не попадают.
