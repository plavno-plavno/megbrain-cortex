"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const test_idp_1 = require("../test/utils/test-idp");
const port = Number(process.env.DEV_IDP_PORT ?? 18080);
void (0, test_idp_1.startTestIdp)({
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
}).then((idp) => console.log(`dev OIDC provider: ${idp.issuer} (client ${idp.clientId})`));
//# sourceMappingURL=dev-idp.js.map