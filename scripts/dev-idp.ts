/**
 * Тестовый OIDC-провайдер для ручной проверки входа с десктоп-клиента на стенде.
 * Впускает одного пользователя без формы. Запуск: `npm run dev:idp`, затем cortex с
 * CORTEX_OIDC_ISSUER=http://127.0.0.1:18080 CORTEX_OIDC_CLIENT_ID=cortex CORTEX_OIDC_CLIENT_SECRET=cortex-secret.
 */
import { startTestIdp } from '../test/utils/test-idp';

const port = Number(process.env.DEV_IDP_PORT ?? 18080);
void startTestIdp({
  port,
  user: {
    sub: process.env.DEV_IDP_SUB ?? 'dev-employee-1',
    email: process.env.DEV_IDP_EMAIL ?? 'employee@acme.local',
    given_name: 'Dev',
    family_name: 'Employee',
    groups: (process.env.DEV_IDP_GROUPS ?? 'employees')
      .split(',')
      .filter(Boolean),
  },
}).then((idp) =>
  console.log(`dev OIDC provider: ${idp.issuer} (client ${idp.clientId})`),
);
