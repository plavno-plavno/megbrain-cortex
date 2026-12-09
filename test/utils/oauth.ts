import { createHash, randomBytes } from 'node:crypto';
import { TestApp } from './app';

export const DESKTOP = {
  clientId: 'megabrain-desktop',
  redirectUri: 'megabrain://auth/callback',
};

export function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return {
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
}

export function authorizeUrl(
  t: TestApp,
  p: { challenge: string; state: string; local?: boolean },
) {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: DESKTOP.clientId,
    redirect_uri: DESKTOP.redirectUri,
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
    ...(p.local ? { local: '1' } : {}),
  });
  return `${t.url}/oauth/authorize?${q}`;
}

/**
 * Адрес, на который ответ отправляет браузер: заголовок `location` или, для возврата в приложение
 * по своей схеме, адрес страницы «Вход выполнен» (meta refresh).
 */
export async function nextUrl(res: Response): Promise<string | null> {
  const loc = res.headers.get('location');
  if (loc) return loc;
  if (res.status !== 200) return null;
  const m = /<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(
    await res.clone().text(),
  );
  return m ? (m[1] as string).replace(/&amp;/g, '&') : null;
}

/** Пройти переадресации до адреса клиента `megabrain://…`; вернуть его параметры. */
export async function followToClient(start: string): Promise<URLSearchParams> {
  let url = start;
  for (let i = 0; i < 10; i++) {
    if (url.startsWith(DESKTOP.redirectUri)) return new URL(url).searchParams;
    const res = await fetch(url, { redirect: 'manual' });
    const loc = await nextUrl(res);
    if (!loc)
      throw new Error(
        `no redirect from ${url}: ${res.status} ${await res.text()}`,
      );
    url = new URL(loc, url).toString();
  }
  throw new Error('too many redirects');
}

export async function tokenRequest(
  t: TestApp,
  body: Record<string, string>,
  form = false,
) {
  const res = await fetch(`${t.url}/oauth/token`, {
    method: 'POST',
    headers: {
      'content-type': form
        ? 'application/x-www-form-urlencoded'
        : 'application/json',
    },
    body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

/** Полный вход через провайдер: токены cortex. */
export async function ssoLogin(t: TestApp) {
  const { verifier, challenge } = pkce();
  const state = randomBytes(8).toString('hex');
  const back = await followToClient(authorizeUrl(t, { challenge, state }));
  if (back.get('state') !== state) throw new Error('state mismatch');
  if (!back.get('code')) throw new Error(`login failed: ${back}`);
  return tokenRequest(t, {
    grant_type: 'authorization_code',
    code: back.get('code') as string,
    code_verifier: verifier,
    redirect_uri: DESKTOP.redirectUri,
    client_id: DESKTOP.clientId,
  });
}

/** Вход через локальную форму `/oauth/login`. */
export async function localFormLogin(
  t: TestApp,
  email: string,
  password: string,
  local = false,
) {
  const { verifier, challenge } = pkce();
  const res = await fetch(authorizeUrl(t, { challenge, state: 's1', local }));
  const html = await res.text();
  const id = /name="request" value="([^"]+)"/.exec(html)?.[1];
  if (!id)
    throw new Error(`no login form: ${res.status} ${html.slice(0, 200)}`);
  const post = await fetch(`${t.url}/oauth/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ request: id, email, password }).toString(),
  });
  const loc = await nextUrl(post);
  if (!loc) return { status: post.status, tokens: null };
  const code = new URL(loc).searchParams.get('code') as string;
  const tok = await tokenRequest(t, {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: DESKTOP.redirectUri,
    client_id: DESKTOP.clientId,
  });
  return { status: post.status, tokens: tok };
}
