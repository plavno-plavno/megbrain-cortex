"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.startTestIdp = startTestIdp;
const node_http_1 = require("node:http");
const node_crypto_1 = require("node:crypto");
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
async function startTestIdp(opts = {}) {
    const key = (0, node_crypto_1.generateKeyPairSync)('rsa', { modulusLength: 2048 });
    const rogue = (0, node_crypto_1.generateKeyPairSync)('rsa', { modulusLength: 2048 });
    const kid = 'idp-' + (0, node_crypto_1.randomBytes)(4).toString('hex');
    const clientId = opts.clientId ?? 'cortex';
    const clientSecret = opts.clientSecret ?? 'cortex-secret';
    let user = opts.user ?? null;
    let forge = false;
    const codes = new Map();
    let issuer = '';
    const send = (res, status, body, headers = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    const readBody = (req) => new Promise((resolve) => {
        let b = '';
        req.on('data', (c) => (b += c));
        req.on('end', () => resolve(new URLSearchParams(b)));
    });
    const sign = (claims, k) => jsonwebtoken_1.default.sign(claims, k, { algorithm: 'RS256', keyid: kid, expiresIn: 300 });
    const handle = async (req, res) => {
        const u = new URL(req.url ?? '/', issuer);
        if (u.pathname === '/.well-known/openid-configuration') {
            return send(res, 200, {
                issuer,
                authorization_endpoint: `${issuer}/authorize`,
                token_endpoint: `${issuer}/token`,
                jwks_uri: `${issuer}/jwks`,
                response_types_supported: ['code'],
                id_token_signing_alg_values_supported: ['RS256'],
                code_challenge_methods_supported: ['S256'],
            });
        }
        if (u.pathname === '/jwks') {
            return send(res, 200, {
                keys: [
                    {
                        ...key.publicKey.export({ format: 'jwk' }),
                        kid,
                        use: 'sig',
                        alg: 'RS256',
                    },
                ],
            });
        }
        if (u.pathname === '/authorize') {
            const q = u.searchParams;
            const redirect = new URL(q.get('redirect_uri') ?? '');
            if (q.get('client_id') !== clientId)
                return send(res, 400, { error: 'unauthorized_client' });
            if (!user) {
                redirect.searchParams.set('error', 'access_denied');
            }
            else {
                const code = (0, node_crypto_1.randomBytes)(16).toString('hex');
                codes.set(code, {
                    user,
                    nonce: q.get('nonce') ?? '',
                    challenge: q.get('code_challenge') ?? '',
                    redirectUri: redirect.toString(),
                });
                redirect.searchParams.set('code', code);
            }
            redirect.searchParams.set('state', q.get('state') ?? '');
            res.writeHead(302, { location: redirect.toString() });
            return res.end();
        }
        if (u.pathname === '/token' && req.method === 'POST') {
            const b = await readBody(req);
            const c = codes.get(b.get('code') ?? '');
            codes.delete(b.get('code') ?? '');
            const challenge = (0, node_crypto_1.createHash)('sha256')
                .update(b.get('code_verifier') ?? '')
                .digest('base64url');
            if (!c ||
                b.get('client_id') !== clientId ||
                b.get('client_secret') !== clientSecret ||
                c.challenge !== challenge ||
                c.redirectUri.split('?')[0] !== b.get('redirect_uri')) {
                return send(res, 400, { error: 'invalid_grant' });
            }
            const idToken = sign({ iss: issuer, aud: clientId, nonce: c.nonce, ...c.user }, forge ? rogue.privateKey : key.privateKey);
            return send(res, 200, {
                access_token: 'idp-at',
                token_type: 'Bearer',
                id_token: idToken,
                expires_in: 300,
            });
        }
        send(res, 404, { error: 'not_found' });
    };
    const server = (0, node_http_1.createServer)((req, res) => void handle(req, res));
    await new Promise((r) => server.listen(opts.port ?? 0, '127.0.0.1', r));
    issuer = `http://127.0.0.1:${server.address().port}`;
    return {
        issuer,
        clientId,
        clientSecret,
        login: (u2) => (user = u2),
        forgeSignature: (on) => (forge = on),
        close: () => new Promise((r) => {
            server.close(() => r());
            server.closeAllConnections();
        }),
    };
}
//# sourceMappingURL=test-idp.js.map