/**
 * Test OIDC provider for manual login verification from the desktop client on the dev stack.
 * Signs in a single user without a form. Run: `npm run dev:idp`, then cortex with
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
