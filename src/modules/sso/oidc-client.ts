import { Injectable } from '@nestjs/common';
import { createHash, createPublicKey, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

export interface OidcSettings {
  issuer: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
}

/** Утверждения провайдера о пользователе после проверки ID-токена. */
export interface IdentityClaims {
  sub: string;
  email?: string;
  given_name?: string;
  family_name?: string;
  name?: string;
  [claim: string]: unknown;
}

export class OidcError extends Error {}

export const b64url = (b: Buffer) => b.toString('base64url');
export const pkceChallenge = (verifier: string) =>
  b64url(createHash('sha256').update(verifier).digest());

/**
 * Проверяющая сторона OIDC (authorization code + PKCE) перед провайдером клиента (задача 3.1).
 * ID-токен проверяется по JWKS провайдера: подпись (RS256/ES256), `iss`, `aud`, срок, `nonce`.
 */
@Injectable()
export class OidcClient {
  private discovery = new Map<string, { at: number; d: Discovery }>();
  private jwks = new Map<
    string,
    { at: number; keys: Record<string, unknown>[] }
  >();

  async authorizationUrl(
    s: OidcSettings,
    redirectUri: string,
  ): Promise<{ url: string; state: string; nonce: string; verifier: string }> {
    const d = await this.discover(s.issuer);
    const state = b64url(randomBytes(24));
    const nonce = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(32));
    const u = new URL(d.authorization_endpoint);
    u.search = new URLSearchParams({
      response_type: 'code',
      client_id: s.clientId,
      redirect_uri: redirectUri,
      scope: s.scopes,
      state,
      nonce,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: 'S256',
    }).toString();
    return { url: u.toString(), state, nonce, verifier };
  }

  async exchange(
    s: OidcSettings,
    p: { code: string; redirectUri: string; verifier: string; nonce: string },
  ): Promise<IdentityClaims> {
    const d = await this.discover(s.issuer);
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: p.code,
      redirect_uri: p.redirectUri,
      code_verifier: p.verifier,
      client_id: s.clientId,
      ...(s.clientSecret ? { client_secret: s.clientSecret } : {}),
    });
    const res = await fetch(d.token_endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new OidcError(`token endpoint ${res.status}`);
    const tok = (await res.json()) as { id_token?: string };
    if (!tok.id_token) throw new OidcError('no id_token');
    return this.verifyIdToken(s, d, tok.id_token, p.nonce);
  }

  private async verifyIdToken(
    s: OidcSettings,
    d: Discovery,
    idToken: string,
    nonce: string,
  ): Promise<IdentityClaims> {
    const kid = jwt.decode(idToken, { complete: true })?.header?.kid;
    let jwk = await this.findKey(d.jwks_uri, kid, false);
    // Провайдер мог сменить ключ: один повторный запрос JWKS.
    if (!jwk) jwk = await this.findKey(d.jwks_uri, kid, true);
    if (!jwk) throw new OidcError('unknown provider key');
    let claims: IdentityClaims;
    try {
      claims = jwt.verify(
        idToken,
        createPublicKey({ key: jwk as any, format: 'jwk' }),
        {
          algorithms: ['RS256', 'ES256', 'PS256'],
          issuer: d.issuer,
          audience: s.clientId,
          clockTolerance: 30,
        },
      ) as IdentityClaims;
    } catch (e) {
      throw new OidcError(`id_token rejected: ${(e as Error).message}`);
    }
    if (claims.nonce !== nonce) throw new OidcError('nonce mismatch');
    if (typeof claims.sub !== 'string' || !claims.sub)
      throw new OidcError('no sub');
    return claims;
  }

  private async findKey(
    uri: string,
    kid: string | undefined,
    refresh: boolean,
  ) {
    const c = this.jwks.get(uri);
    let keys =
      c && !refresh && Date.now() - c.at < 600_000 ? c.keys : undefined;
    if (!keys) {
      const res = await fetch(uri, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new OidcError(`jwks ${res.status}`);
      keys =
        ((await res.json()) as { keys: Record<string, unknown>[] }).keys ?? [];
      this.jwks.set(uri, { at: Date.now(), keys });
    }
    return keys.find((k) => (kid ? k.kid === kid : true));
  }

  private async discover(issuer: string): Promise<Discovery> {
    const c = this.discovery.get(issuer);
    if (c && Date.now() - c.at < 3_600_000) return c.d;
    const res = await fetch(`${issuer}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new OidcError(`discovery ${res.status}`);
    const d = (await res.json()) as Discovery;
    if (d.issuer.replace(/\/+$/, '') !== issuer)
      throw new OidcError('issuer mismatch');
    this.discovery.set(issuer, { at: Date.now(), d });
    return d;
  }
}
