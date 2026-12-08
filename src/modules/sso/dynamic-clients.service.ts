import { HttpException, Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import Redis from 'ioredis';
import { randomBytes } from 'node:crypto';
import { DataSource, IsNull, LessThan } from 'typeorm';
import { z } from 'zod';
import { b64url } from './oidc-client';
import { McpSettingsService } from './mcp-settings.service';
import { OAuthClientEntity, OAuthConsentEntity } from './oauth-client.entity';

/** Ошибка регистрации клиента по RFC 7591: `error` и `error_description`. */
export class RegistrationError extends HttpException {
  constructor(error: string, description: string, status = 400) {
    super({ error, error_description: description }, status);
  }
}

const REGISTRATIONS_PER_HOUR = 20;
const UNUSED_DAYS = 30;

const Metadata = z.object({
  redirect_uris: z.array(z.string().max(500)).min(1).max(5),
  client_name: z.string().trim().min(1).max(200).optional(),
  token_endpoint_auth_method: z.string().optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
});

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Петлевой адрес `http://127.0.0.1|localhost|[::1]:<порт>/…` (RFC 8252, 7.3). */
export function isLoopback(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.protocol === 'http:' && LOOPBACK.has(u.hostname) && !u.hash;
  } catch {
    return false;
  }
}

/** Совпадение адреса возврата: точное, а для петлевых — без сравнения порта (RFC 8252). */
export function redirectMatches(registered: string, actual: string): boolean {
  if (registered === actual) return true;
  if (!isLoopback(registered) || !isLoopback(actual)) return false;
  const a = new URL(registered);
  const b = new URL(actual);
  return (
    a.hostname === b.hostname &&
    a.pathname === b.pathname &&
    a.search === b.search
  );
}

/**
 * Динамически зарегистрированные публичные клиенты (RFC 7591; cortex-mcp-server, задачи 2.2–2.4) и их
 * согласия. Клиенты из конфигурации (клиент megabrain, консоль) здесь не хранятся.
 */
@Injectable()
export class DynamicClientsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @Inject('RedisClient') private readonly redis: Redis,
    private readonly settings: McpSettingsService,
  ) {}

  private get clients() {
    return this.ds.getRepository(OAuthClientEntity);
  }

  async register(raw: unknown, ip: string) {
    if (!(await this.settings.enabled()))
      throw new RegistrationError(
        'access_denied',
        'MCP access is disabled',
        403,
      );
    const key = `oauth:register:${ip}`;
    const n = await this.redis.incr(key);
    if (n === 1) await this.redis.expire(key, 3600);
    if (n > REGISTRATIONS_PER_HOUR)
      throw new RegistrationError(
        'invalid_client_metadata',
        'too many registrations, try later',
        429,
      );
    const m = Metadata.safeParse(raw);
    if (!m.success)
      throw new RegistrationError(
        'invalid_client_metadata',
        m.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; '),
      );
    const d = m.data;
    if (d.token_endpoint_auth_method && d.token_endpoint_auth_method !== 'none')
      throw new RegistrationError(
        'invalid_client_metadata',
        'only public clients (token_endpoint_auth_method=none) are supported',
      );
    const grants = d.grant_types ?? ['authorization_code', 'refresh_token'];
    if (grants.some((g) => g !== 'authorization_code' && g !== 'refresh_token'))
      throw new RegistrationError(
        'invalid_client_metadata',
        'grant_types: only authorization_code and refresh_token',
      );
    if ((d.response_types ?? ['code']).some((r) => r !== 'code'))
      throw new RegistrationError(
        'invalid_client_metadata',
        'response_types: only code',
      );
    const allowed = await this.settings.allowedRedirects();
    const bad = d.redirect_uris.filter(
      (u) => !isLoopback(u) && !allowed.includes(u),
    );
    if (bad.length)
      throw new RegistrationError(
        'invalid_redirect_uri',
        `redirect_uri is not allowed: ${bad.join(', ')}`,
      );
    await this.cleanup();
    const c = await this.clients.save(
      this.clients.create({
        id: `mcp-${b64url(randomBytes(16))}`,
        name: d.client_name ?? 'MCP client',
        redirectUris: d.redirect_uris,
        lastUsedAt: null,
        revokedAt: null,
      }),
    );
    return {
      client_id: c.id,
      client_id_issued_at: Math.floor(c.createdAt.getTime() / 1000),
      client_name: c.name,
      redirect_uris: c.redirectUris,
      grant_types: grants,
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  /** Неиспользованные клиенты старше 30 дней удаляются вместе с согласиями. */
  private async cleanup() {
    const before = new Date(Date.now() - UNUSED_DAYS * 86_400_000);
    await this.clients.delete({
      lastUsedAt: IsNull(),
      createdAt: LessThan(before),
    });
  }

  /** Действующий (не отозванный) клиент. */
  async find(id: string | undefined): Promise<OAuthClientEntity | null> {
    if (!id || !id.startsWith('mcp-')) return null;
    const c = await this.clients.findOneBy({ id });
    return c && !c.revokedAt ? c : null;
  }

  async touch(id: string) {
    await this.clients.update({ id }, { lastUsedAt: new Date() });
  }

  async hasConsent(clientId: string, userId: number) {
    return this.ds
      .getRepository(OAuthConsentEntity)
      .existsBy({ clientId, userId });
  }

  async grantConsent(clientId: string, userId: number) {
    await this.ds
      .getRepository(OAuthConsentEntity)
      .upsert({ clientId, userId }, ['clientId', 'userId']);
  }

  /** Все клиенты для экрана консоли — с отозванными, новые сверху. */
  list() {
    return this.clients.find({ order: { createdAt: 'DESC' } });
  }

  async revoke(id: string) {
    await this.clients.update({ id }, { revokedAt: new Date() });
  }
}
