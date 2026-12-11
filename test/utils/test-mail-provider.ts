import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';

/**
 * Test mail OAuth provider (replaces Google and Microsoft): formless login, code + PKCE, refresh tokens,
 * access revocation. For tests and manual verification on a test environment; does not work with real users.
 */
export interface TestMailProvider {
  readonly url: string;
  /** Whose mailbox will "sign in" on the next `/authorize`; `null` — user denied access. */
  login(address: string | null): void;
  /** Do not issue a refresh token (user did not grant offline access). */
  withholdRefresh(on: boolean): void;
  /** Revoke access: token refresh responds with `invalid_grant`. */
  revokeAll(): void;
  /** Number of times tokens were refreshed. */
  readonly refreshes: number;
  close(): Promise<void>;
}

const unsignedJwt = (claims: object) =>
  `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.`;

const body = (req: IncomingMessage) =>
  new Promise<URLSearchParams>((resolve) => {
    let s = '';
    req.on('data', (d) => (s += d));
    req.on('end', () => resolve(new URLSearchParams(s)));
  });

export async function startTestMailProvider(): Promise<TestMailProvider> {
  let next: string | null = 'user@gmail.test';
  let noRefresh = false;
  let refreshes = 0;
  const codes = new Map<
    string,
    { address: string; challenge: string; redirect: string }
  >();
  const refreshTokens = new Map<string, string>();
  const server: Server = createServer((req, res) => {
    void (async () => {
      const u = new URL(req.url ?? '/', 'http://x');
      if (u.pathname === '/authorize') {
        const redirect = new URL(u.searchParams.get('redirect_uri') ?? '');
        redirect.searchParams.set('state', u.searchParams.get('state') ?? '');
        if (next === null) {
          redirect.searchParams.set('error', 'access_denied');
        } else {
          const code = randomBytes(12).toString('hex');
          codes.set(code, {
            address: next,
            challenge: u.searchParams.get('code_challenge') ?? '',
            redirect: u.searchParams.get('redirect_uri') ?? '',
          });
          redirect.searchParams.set('code', code);
        }
        res.writeHead(302, { location: redirect.toString() }).end();
        return;
      }
      if (u.pathname === '/token' && req.method === 'POST') {
        const p = await body(req);
        const json = (status: number, o: object) =>
          res
            .writeHead(status, { 'content-type': 'application/json' })
            .end(JSON.stringify(o));
        if (p.get('grant_type') === 'authorization_code') {
          const c = codes.get(p.get('code') ?? '');
          codes.delete(p.get('code') ?? '');
          const verifier = p.get('code_verifier') ?? '';
          if (
            !c ||
            c.redirect !== p.get('redirect_uri') ||
            createHash('sha256').update(verifier).digest('base64url') !==
              c.challenge
          ) {
            return json(400, { error: 'invalid_grant' });
          }
          const refresh = randomBytes(16).toString('hex');
          refreshTokens.set(refresh, c.address);
          return json(200, {
            access_token: randomBytes(16).toString('hex'),
            expires_in: 3599,
            token_type: 'Bearer',
            ...(noRefresh ? {} : { refresh_token: refresh }),
            id_token: unsignedJwt({ email: c.address }),
          });
        }
        if (p.get('grant_type') === 'refresh_token') {
          const address = refreshTokens.get(p.get('refresh_token') ?? '');
          if (!address) return json(400, { error: 'invalid_grant' });
          refreshes += 1;
          return json(200, {
            access_token: `at-${randomBytes(8).toString('hex')}`,
            expires_in: 3599,
            token_type: 'Bearer',
          });
        }
        return json(400, { error: 'unsupported_grant_type' });
      }
      res.writeHead(404).end();
    })();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    login: (a) => (next = a),
    withholdRefresh: (on) => (noRefresh = on),
    revokeAll: () => refreshTokens.clear(),
    get refreshes() {
      return refreshes;
    },
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
