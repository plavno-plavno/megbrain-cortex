import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'node:crypto';
import { DataSource } from 'typeorm';
import type { MailboxToken } from '@megabrain/contracts/cortex';
import { AllConfigType } from '@config/config.type';
import type {
  MailProviderConfig,
  MailProviderId,
} from '@config/mailbox.config';
import { OAuthStore } from '@modules/sso/oauth-store';
import { User } from '@usersModule/entities/user.entity';
import { MailAccount } from './mail-account.entity';
import { VaultKv } from './vault-kv';

const b64url = (b: Buffer) => b.toString('base64url');

/** Ошибка подключения, понятная пользователю: показывается на странице после входа. */
export class MailboxError extends Error {
  constructor(
    readonly code:
      | 'provider_unavailable'
      | 'unknown_request'
      | 'access_denied'
      | 'no_refresh_token'
      | 'no_address'
      | 'exchange_failed',
    message: string,
  ) {
    super(message);
  }
}

interface Pending {
  userId: number;
  provider: MailProviderId;
  verifier: string;
}

/** Утверждения ID-токена из ответа token-эндпоинта: получен напрямую по TLS, подпись не проверяется (OIDC Core 3.1.3.7). */
function idTokenClaims(idToken: unknown): Record<string, unknown> {
  if (typeof idToken !== 'string') return {};
  const part = idToken.split('.')[1];
  if (!part) return {};
  try {
    return JSON.parse(
      Buffer.from(part, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Подключение почтового ящика пользователя для уведомлений (спека `notification-channels`): OAuth Google и
 * Microsoft с PKCE, refresh-токен в vault, выдача megabrain-core короткоживущего токена доступа.
 */
@Injectable()
export class MailboxService {
  constructor(
    private readonly config: ConfigService<AllConfigType>,
    @InjectDataSource() private readonly ds: DataSource,
    private readonly store: OAuthStore,
    private readonly vault: VaultKv,
  ) {}

  /** Провайдеры, которые можно предложить пользователю. */
  providers(): MailProviderId[] {
    if (!this.vault.configured) return [];
    const p = this.config.get('mailbox', { infer: true })?.providers ?? {};
    return (['google', 'microsoft'] as const).filter((id) => !!p[id]);
  }

  private provider(id: string): MailProviderConfig {
    const p = this.config.get('mailbox', { infer: true })?.providers ?? {};
    const cfg =
      (id === 'google' || id === 'microsoft') && this.vault.configured
        ? p[id]
        : undefined;
    if (!cfg)
      throw new MailboxError(
        'provider_unavailable',
        `mail provider ${id} is not configured`,
      );
    return cfg;
  }

  private redirectUri(id: MailProviderId): string {
    const base = this.config.getOrThrow('sso', { infer: true }).publicUrl;
    return `${base}/oauth/mailbox/${id}/callback`;
  }

  /** Адрес входа у провайдера; состояние и PKCE — в Redis на 10 минут. */
  async start(userId: number, providerId: string): Promise<{ url: string }> {
    const p = this.provider(providerId);
    const state = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(32));
    await this.store.put(
      'mailbox',
      state,
      { userId, provider: p.id, verifier } satisfies Pending,
      600,
    );
    const u = new URL(p.authorizeUrl);
    const params: Record<string, string> = {
      client_id: p.clientId,
      redirect_uri: this.redirectUri(p.id),
      response_type: 'code',
      scope: p.scopes,
      state,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      ...p.extraParams,
    };
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    return { url: u.toString() };
  }

  private async tokenRequest(
    p: MailProviderConfig,
    body: Record<string, string>,
  ) {
    const res = await fetch(p.tokenUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams({
        client_id: p.clientId,
        client_secret: p.clientSecret,
        ...body,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    return { ok: res.ok, json };
  }

  /** Возврат от провайдера: обмен кода, refresh-токен — в vault, ящик — в профиль. */
  async callback(
    providerId: string,
    q: { code?: string; state?: string; error?: string },
  ): Promise<MailAccount> {
    const pending = q.state
      ? await this.store.take<Pending>('mailbox', q.state)
      : null;
    if (!pending || pending.provider !== providerId) {
      throw new MailboxError(
        'unknown_request',
        'unknown or expired connection request',
      );
    }
    if (q.error || !q.code)
      throw new MailboxError('access_denied', 'access was not granted');
    const p = this.provider(providerId);
    const { ok, json } = await this.tokenRequest(p, {
      grant_type: 'authorization_code',
      code: q.code,
      redirect_uri: this.redirectUri(p.id),
      code_verifier: pending.verifier,
    });
    if (!ok)
      throw new MailboxError(
        'exchange_failed',
        'provider rejected the authorization code',
      );
    const refresh = json.refresh_token;
    if (typeof refresh !== 'string' || refresh === '') {
      throw new MailboxError(
        'no_refresh_token',
        'provider did not grant offline access',
      );
    }
    const claims = idTokenClaims(json.id_token);
    const address = [claims.email, claims.preferred_username].find(
      (v): v is string => typeof v === 'string' && v.includes('@'),
    );
    if (!address)
      throw new MailboxError(
        'no_address',
        'provider did not return the mailbox address',
      );
    const secretPath = `megabrain/mail/user-${pending.userId}`;
    await this.vault.put(secretPath, {
      provider: p.id,
      refresh_token: refresh,
    });
    const repo = this.ds.getRepository(MailAccount);
    await repo.delete({ user: { id: pending.userId } });
    return repo.save(
      repo.create({
        user: { id: pending.userId } as User,
        provider: p.id,
        address: address.toLowerCase(),
        state: 'connected',
        secretPath,
      }),
    );
  }

  async account(userId: number): Promise<MailAccount | null> {
    return this.ds
      .getRepository(MailAccount)
      .findOneBy({ user: { id: userId } });
  }

  async disconnect(userId: number): Promise<void> {
    const a = await this.account(userId);
    if (!a) return;
    await this.vault.remove(a.secretPath);
    await this.ds.getRepository(MailAccount).delete({ id: a.id });
  }

  /** Токен доступа для megabrain-core; отказ провайдера переводит ящик в «требуется повторный вход». */
  async token(userId: number): Promise<MailboxToken> {
    const a = await this.account(userId);
    if (!a) return { state: 'none' };
    if (a.state !== 'connected')
      return {
        state: 'reauth_required',
        provider: a.provider,
        address: a.address,
      };
    const secret = await this.vault.get(a.secretPath);
    const p = this.provider(a.provider);
    const refresh = secret?.refresh_token;
    const { ok, json } = refresh
      ? await this.tokenRequest(p, {
          grant_type: 'refresh_token',
          refresh_token: refresh,
          scope: p.scopes,
        })
      : {
          ok: false,
          json: { error: 'invalid_grant' } as Record<string, unknown>,
        };
    if (!ok || typeof json.access_token !== 'string') {
      if (json.error === 'invalid_grant' || !refresh) {
        await this.ds
          .getRepository(MailAccount)
          .update({ id: a.id }, { state: 'reauth_required' });
        return {
          state: 'reauth_required',
          provider: a.provider,
          address: a.address,
        };
      }
      throw new Error('mail provider token refresh failed');
    }
    // Microsoft выдаёт новый refresh-токен при каждом обновлении — сохраняем его.
    if (
      typeof json.refresh_token === 'string' &&
      json.refresh_token !== refresh
    ) {
      await this.vault.put(a.secretPath, {
        provider: a.provider,
        refresh_token: json.refresh_token,
      });
    }
    const ttl = typeof json.expires_in === 'number' ? json.expires_in : 3600;
    return {
      state: 'connected',
      provider: a.provider,
      address: a.address,
      accessToken: json.access_token,
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    };
  }
}
