import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { createHash } from 'node:crypto';
import { DirectoryLoginService } from '@modules/directory/directory-login.service';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { AllConfigType } from '@config/config.type';
import { OAuthClient } from '@config/sso.config';
import { AuthService } from '@modules/auth/auth.service';
import { SessionService } from '@modules/session/session.service';
import { UsersService } from '@usersModule/users.service';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { DevicesService } from '@modules/devices/devices.service';
import { userRef } from '@utils/ids/external-id';
import { b64url, OidcClient, pkceChallenge } from './oidc-client';
import { OAuthStore } from './oauth-store';
import { UserDisabledError, UserProvisioning } from './user-provisioning';
import { ProvisioningService } from '@modules/provisioning/provisioning.service';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditService } from '@modules/audit/audit.service';
import { hasPermission } from '@utils/has-permission';
import {
  DynamicClientsService,
  redirectMatches,
} from './dynamic-clients.service';
import { McpSettingsService } from './mcp-settings.service';
import { MCP_CHANNEL, mcpResource, publicBase } from './mcp-resource';

/** Право подключаться к cortex через MCP (cortex-mcp-server, «Право на доступ через MCP»). */
export const MCP_USE_PERMISSION = 'admin:mcp:use';

/** Ошибка OAuth в ответе `/oauth/token`: `error` по RFC 6749 и `code` для клиента. */
export class OAuthError extends HttpException {
  constructor(status: number, error: string, code: string, message: string) {
    super({ error, code, message, error_description: message }, status);
  }
}

/** Ошибка запроса авторизации до проверки `redirect_uri`: переадресовать клиента нельзя. */
export class AuthorizeRequestError extends Error {}

/** Ошибка запроса после проверки `redirect_uri`: клиента переадресуют с `error` (например, `invalid_target`). */
export class AuthorizeRedirect extends Error {
  constructor(readonly url: string) {
    super('authorize redirect');
  }
}

export interface AuthorizeParams {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  state?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  /** Ресурс (RFC 8707): для MCP-клиентов — адрес `/mcp`. */
  resource?: string;
}

interface Pending {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  rpVerifier?: string;
  nonce?: string;
  /** Динамически зарегистрированный MCP-клиент: нужно право и согласие, токен — только для `/mcp`. */
  dynamic?: boolean;
  clientName?: string;
}

interface IssuedCode {
  userId: number;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  dynamic?: boolean;
}

/** Ожидающее согласие: запрос входа и уже проверенный пользователь. */
type PendingConsent = Pending & { userId: number };

const PENDING_TTL = 600;
const CODE_TTL = 60;
const CHALLENGE = /^[A-Za-z0-9_-]{43,128}$/;
const LOGIN_MAX_FAILURES = 10;
const LOGIN_WINDOW_SEC = 15 * 60;

/** Слишком много неудачных попыток входа формой для этого логина. */
export class LoginThrottledError extends Error {
  constructor() {
    super('Слишком много попыток входа. Попробуйте через 15 минут.');
  }
}

/**
 * Вход сотрудника (identity-access; задачи 3.1–3.3). Для десктоп-клиента и консоли cortex —
 * сервер авторизации (code + PKCE), перед OIDC-провайдером клиента — проверяющая сторона.
 * Без настроенного OIDC — локальная форма входа (первичная настройка и стенд).
 */
@Injectable()
export class SsoService {
  private readonly log = new Logger('Sso');

  constructor(
    private readonly config: ConfigService<AllConfigType>,
    private readonly oidc: OidcClient,
    private readonly store: OAuthStore,
    private readonly provisioning: UserProvisioning,
    private readonly environment: ProvisioningService,
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly users: UsersService,
    private readonly devices: DevicesService,
    private readonly jwt: JwtService,
    private readonly dynamic: DynamicClientsService,
    private readonly mcpSettings: McpSettingsService,
    private readonly audit: AuditService,
    @InjectDataSource() private readonly ds: DataSource,
    private readonly directory: DirectoryLoginService,
    @Inject('RedisClient') private readonly redis: Redis,
  ) {}

  private get sso() {
    return this.config.getOrThrow('sso', { infer: true });
  }

  get oidcEnabled(): boolean {
    return !!this.sso.oidc;
  }

  private client(id: string | undefined): OAuthClient | undefined {
    return this.sso.clients.find((c) => c.id === id);
  }

  /** Проверить запрос авторизации; ошибка до проверки `redirect_uri` — `AuthorizeRequestError`. */
  async validate(p: AuthorizeParams): Promise<Pending> {
    const fixed = this.client(p.client_id);
    const dyn = fixed ? null : await this.dynamic.find(p.client_id);
    if (!fixed && !dyn) throw new AuthorizeRequestError('unknown client_id');
    if (dyn && !(await this.mcpSettings.enabled()))
      throw new AuthorizeRequestError('MCP access is disabled');
    const uri = p.redirect_uri;
    const registered = fixed
      ? !!uri && fixed.redirectUris.includes(uri)
      : !!uri && dyn!.redirectUris.some((r) => redirectMatches(r, uri));
    if (!uri || !registered) {
      throw new AuthorizeRequestError(
        'redirect_uri is not registered for the client',
      );
    }
    if (p.response_type !== 'code')
      throw new AuthorizeRequestError('response_type must be code');
    if (
      p.code_challenge_method !== 'S256' ||
      !p.code_challenge ||
      !CHALLENGE.test(p.code_challenge)
    ) {
      throw new AuthorizeRequestError('PKCE S256 code_challenge is required');
    }
    if (!p.state || p.state.length > 512)
      throw new AuthorizeRequestError('state is required');
    const pending: Pending = {
      clientId: fixed ? fixed.id : dyn!.id,
      redirectUri: uri,
      state: p.state,
      codeChallenge: p.code_challenge,
      ...(dyn ? { dynamic: true, clientName: dyn.name } : {}),
    };
    // Ресурс: MCP-клиенту — только `/mcp` этого cortex (RFC 8707); встроенным клиентам параметр не нужен.
    if (
      dyn &&
      p.resource !== undefined &&
      p.resource.replace(/\/+$/, '') !== mcpResource(this.config)
    )
      throw new AuthorizeRedirect(
        this.redirectWithError(pending, 'invalid_target', 'unknown resource'),
      );
    return pending;
  }

  /** Начать вход у провайдера: адрес, на который переадресовать браузер. */
  async startOidc(pending: Pending): Promise<string> {
    const o = this.sso.oidc;
    if (!o) throw new Error('OIDC is not configured');
    const a = await this.oidc.authorizationUrl(o, this.callbackUrl());
    await this.store.put(
      'pending',
      a.state,
      { ...pending, rpVerifier: a.verifier, nonce: a.nonce },
      PENDING_TTL,
    );
    return a.url;
  }

  /** Источники CSP `form-action` для адресов возврата клиентов: схема для `megabrain://`, адрес для http(s). */
  formActionSources(pending?: {
    redirectUri: string;
    dynamic?: boolean;
  }): string[] {
    const out = new Set<string>();
    // Адрес возврата MCP-клиента известен только из запроса (порт петлевого адреса — любой).
    if (pending?.dynamic) out.add(pending.redirectUri);
    for (const c of this.sso.clients) {
      for (const u of c.redirectUris) {
        const { protocol } = new URL(u);
        out.add(protocol === 'http:' || protocol === 'https:' ? u : protocol);
      }
    }
    return [...out];
  }

  /** Запрос локальной формы без изъятия — для CSP повторного показа формы. */
  peekLocal(id: string) {
    return this.store.peek<Pending>('local', id);
  }

  /** Запомнить запрос для локальной формы; возвращает её идентификатор. */
  async startLocal(pending: Pending): Promise<string> {
    const id = b64url(randomBytes(24));
    await this.store.put('local', id, pending, PENDING_TTL);
    return id;
  }

  /**
   * Возврат от провайдера. Любая ошибка провайдера или проверки ответа даёт клиенту `access_denied`
   * без раскрытия причины (сценарий «Провайдер отклонил вход»); причина — только в журнале cortex.
   */
  async callback(q: {
    code?: string;
    state?: string;
    error?: string;
  }): Promise<string> {
    const pending = q.state
      ? await this.store.take<Pending>('pending', q.state)
      : null;
    if (!pending)
      throw new AuthorizeRequestError('unknown or expired login request');
    const o = this.sso.oidc;
    try {
      if (!o) throw new Error('OIDC is not configured');
      if (q.error || !q.code)
        throw new Error(`provider error: ${q.error ?? 'no code'}`);
      const identity = await this.oidc.exchange(o, {
        code: q.code,
        redirectUri: this.callbackUrl(),
        verifier: pending.rpVerifier as string,
        nonce: pending.nonce as string,
      });
      const { user, created } = await this.provisioning.fromIdentity(identity);
      // Окружение нового пользователя готовит core; вход его не ждёт (user-provisioning).
      if (created) this.environment.startInBackground(user.id);
      return this.redirectWithCode(pending, user.id);
    } catch (e) {
      this.log.warn(`OIDC login rejected: ${(e as Error).message}`);
      const desc =
        e instanceof UserDisabledError ? 'user_disabled' : 'login failed';
      return this.redirectWithError(pending, 'access_denied', desc);
    }
  }

  /** Локальная форма: e-mail и пароль. `null` — неверные данные, форму показать снова. */
  async localLogin(
    id: string,
    email: string,
    password: string,
  ): Promise<string | null> {
    const pending = await this.store.take<Pending>('local', id);
    if (!pending)
      throw new AuthorizeRequestError(
        'Запрос входа устарел или уже использован. Начните вход заново в приложении.',
      );
    // Ограничение частоты: не больше LOGIN_MAX_FAILURES неудачных попыток на логин за LOGIN_WINDOW_SEC.
    const failKey = `login-fail:${createHash('sha256').update(email.trim().toLowerCase()).digest('hex')}`;
    if (Number(await this.redis.get(failKey)) >= LOGIN_MAX_FAILURES) {
      await this.store.put('local', id, pending, PENDING_TTL);
      throw new LoginThrottledError();
    }
    const userId = await this.checkPassword(email, password);
    if (userId === null) {
      await this.redis
        .multi()
        .incr(failKey)
        .expire(failKey, LOGIN_WINDOW_SEC)
        .exec();
      // Форма показывается снова с тем же запросом.
      await this.store.put('local', id, pending, PENDING_TTL);
      return null;
    }
    return this.redirectWithCode(pending, userId);
  }

  /** Включён ли вход паролем AD: форма тогда принимает логин, а не только e-mail. */
  directoryLoginEnabled(): Promise<boolean> {
    return this.directory.enabled();
  }

  /**
   * Проверка пароля формы: пользователь каталога — bind'ом в AD (directory-sync, «Вход паролем каталога»),
   * остальные — локальным паролем. Возвращает номер пользователя или null.
   */
  private async checkPassword(
    login: string,
    password: string,
  ): Promise<number | null> {
    let fromDirectory: number | null | undefined;
    try {
      fromDirectory = await this.directory.verify(login, password);
    } catch (e) {
      // Каталог недоступен: вход отклоняется; в лог — только код, без логина и пароля.
      this.log.warn(
        `directory login unavailable: ${(e as { code?: string }).code ?? 'error'}`,
      );
      fromDirectory = null;
    }
    if (fromDirectory !== undefined) {
      if (fromDirectory === null) return null;
      const user = await this.users.findOne({ id: fromDirectory });
      return user?.status?.id === StatusEnum.active ? user.id : null;
    }
    const user = await this.users.findOne({
      email: login.trim().toLowerCase(),
    });
    const ok =
      !!user?.password &&
      (await bcrypt.compare(password, user.password)) &&
      user.status?.id === StatusEnum.active &&
      this.auth.localLoginAllowed(user);
    return ok && user ? user.id : null;
  }

  /** `POST /oauth/token`. */
  async token(body: Record<string, unknown>) {
    const grant = body.grant_type;
    if (grant === 'authorization_code') return this.exchangeCode(body);
    if (grant === 'refresh_token') return this.refresh(body);
    throw new OAuthError(
      400,
      'unsupported_grant_type',
      'invalid_request',
      'unsupported grant_type',
    );
  }

  private async exchangeCode(b: Record<string, unknown>) {
    const code = typeof b.code === 'string' ? b.code : '';
    const issued = code
      ? await this.store.take<IssuedCode>('code', code)
      : null;
    const bad = () =>
      new OAuthError(
        400,
        'invalid_grant',
        'invalid_grant',
        'invalid authorization code',
      );
    if (!issued) throw bad();
    if (
      issued.clientId !== b.client_id ||
      issued.redirectUri !== b.redirect_uri
    )
      throw bad();
    const verifier = typeof b.code_verifier === 'string' ? b.code_verifier : '';
    const expected = Buffer.from(issued.codeChallenge);
    const actual = Buffer.from(verifier ? pkceChallenge(verifier) : '');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      throw bad();

    const user = await this.users.findOne({ id: issued.userId }, [
      'roles',
      'roles.permission',
    ]);
    if (user) await this.users.attachEffectiveRoles(user);
    if (!user || user.status?.id !== StatusEnum.active) {
      throw new OAuthError(
        400,
        'invalid_grant',
        'user_disabled',
        'user disabled',
      );
    }
    if (issued.dynamic) return this.issueMcp(issued, user);
    const session = await this.sessions.create({ user });
    const t = await this.auth.getTokensData({ user, sessionId: session.id });
    return {
      access_token: t.token,
      token_type: 'Bearer',
      refresh_token: t.refreshToken,
      expires_in: Math.round((t.tokenExpires - Date.now()) / 1000),
      user: {
        id: userRef(user.id),
        tenant: this.config.getOrThrow('cortex', { infer: true }).tenant,
        email: user.email,
      },
    };
  }

  /** Токен MCP-клиента: сессия с каналом `mcp`, аудитория — ресурс `/mcp`; вход пишется в журнал. */
  private async issueMcp(
    issued: IssuedCode,
    user: NonNullable<Awaited<ReturnType<UsersService['findOne']>>>,
  ) {
    const client = await this.dynamic.find(issued.clientId);
    if (!client || !hasPermission(user, MCP_USE_PERMISSION))
      throw new OAuthError(
        400,
        'invalid_grant',
        'mcp_not_allowed',
        'MCP access is not allowed',
      );
    const session = await this.sessions.create({
      user,
      clientId: client.id,
      channel: MCP_CHANNEL,
      lastSeenAt: new Date(),
    });
    const t = await this.auth.getTokensData({
      user,
      sessionId: session.id,
      audience: mcpResource(this.config),
    });
    await this.dynamic.touch(client.id);
    await this.audit.record(this.ds.manager, {
      actor: userRef(user.id),
      action: 'mcp.client_login',
      subjectType: 'oauth_client',
      subjectId: client.id,
      details: { client: client.name, session: session.id },
    });
    return {
      access_token: t.token,
      token_type: 'Bearer',
      refresh_token: t.refreshToken,
      expires_in: Math.round((t.tokenExpires - Date.now()) / 1000),
    };
  }

  private async refresh(b: Record<string, unknown>) {
    const raw = typeof b.refresh_token === 'string' ? b.refresh_token : '';
    let sessionId: number;
    try {
      sessionId = (
        await this.jwt.verifyAsync<{ sessionId: number }>(raw, {
          secret: this.config.getOrThrow('auth.refreshSecret', { infer: true }),
        })
      ).sessionId;
    } catch {
      throw new OAuthError(
        401,
        'invalid_grant',
        'session_revoked',
        'invalid refresh token',
      );
    }
    const deviceId = typeof b.device_id === 'string' ? b.device_id : undefined;
    let r: Awaited<ReturnType<AuthService['refreshSession']>>;
    try {
      r = await this.auth.refreshSession(sessionId, deviceId);
    } catch (e) {
      if (e instanceof HttpException) {
        const body = e.getResponse() as { code?: string; message?: string };
        throw new OAuthError(
          e.getStatus(),
          'invalid_grant',
          body.code ?? 'invalid_grant',
          body.message ?? 'refresh rejected',
        );
      }
      throw e;
    }
    // Сессия MCP-клиента обновляется только им самим и пока клиент не отозван.
    if (
      r.session.channel === MCP_CHANNEL &&
      (b.client_id !== r.session.clientId ||
        !(await this.dynamic.find(r.session.clientId ?? undefined)))
    )
      throw new OAuthError(
        401,
        'invalid_grant',
        'session_revoked',
        'client revoked or does not match the session',
      );
    const device = r.session.device;
    if (device) await this.devices.touch([device.id]);
    return {
      access_token: r.token,
      token_type: 'Bearer',
      refresh_token: r.refreshToken,
      expires_in: Math.round((r.tokenExpires - Date.now()) / 1000),
      ...(device
        ? { policy: await this.devices.policyFor(r.session.user.id) }
        : {}),
    };
  }

  private callbackUrl(): string {
    return `${this.sso.publicUrl}/oauth/callback`;
  }

  private async redirectWithCode(p: Pending, userId: number): Promise<string> {
    if (p.dynamic) {
      const user = await this.users.findOne({ id: userId }, [
        'roles',
        'roles.permission',
      ]);
      if (user) await this.users.attachEffectiveRoles(user);
      if (!hasPermission(user ?? undefined, MCP_USE_PERMISSION))
        return this.redirectWithError(p, 'access_denied', 'mcp_not_allowed');
      if (!(await this.dynamic.hasConsent(p.clientId, userId))) {
        const id = b64url(randomBytes(24));
        await this.store.put('consent', id, { ...p, userId }, PENDING_TTL);
        return `${publicBase(this.config)}/oauth/consent?request=${id}`;
      }
    }
    return this.issueCode(p, userId);
  }

  /** Экран согласия: кто просит доступ (запрос не изымается). */
  async consentRequest(id: string) {
    const c = await this.store.peek<PendingConsent>('consent', id);
    if (!c)
      throw new AuthorizeRequestError(
        'Запрос входа устарел или уже использован. Начните вход заново в приложении.',
      );
    return {
      clientName: c.clientName ?? c.clientId,
      redirectUri: c.redirectUri,
    };
  }

  /** Решение на экране согласия: «Разрешить» — код и запомненное согласие, «Отклонить» — `access_denied`. */
  async consentDecide(id: string, allow: boolean): Promise<string> {
    const c = await this.store.take<PendingConsent>('consent', id);
    if (!c)
      throw new AuthorizeRequestError(
        'Запрос входа устарел или уже использован. Начните вход заново в приложении.',
      );
    if (!allow)
      return this.redirectWithError(c, 'access_denied', 'consent denied');
    await this.dynamic.grantConsent(c.clientId, c.userId);
    return this.issueCode(c, c.userId);
  }

  private async issueCode(p: Pending, userId: number): Promise<string> {
    const code = b64url(randomBytes(32));
    const issued: IssuedCode = {
      userId,
      clientId: p.clientId,
      redirectUri: p.redirectUri,
      codeChallenge: p.codeChallenge,
      ...(p.dynamic ? { dynamic: true } : {}),
    };
    await this.store.put('code', code, issued, CODE_TTL);
    await this.handOver(p, { code, state: p.state });
    return withQuery(p.redirectUri, { code, state: p.state });
  }

  redirectWithError(p: Pending, error: string, description: string): string {
    void this.handOver(p, {
      error,
      error_description: description,
      state: p.state,
    }).catch(() => undefined);
    return withQuery(p.redirectUri, {
      error,
      error_description: description,
      state: p.state,
    });
  }

  /**
   * Передача результата входа приложению без перехода по ссылке схемы (`megabrain://`): браузер не всегда
   * открывает приложение. Ключ — хэш `client_id` и `state`; код без PKCE-верификатора приложения бесполезен.
   */
  private async handOver(
    p: Pending,
    result: Record<string, string>,
  ): Promise<void> {
    if (p.dynamic || /^https?:/i.test(p.redirectUri)) return;
    await this.store.put(
      'handoff',
      handoffKey(p.clientId, p.state),
      result,
      CODE_TTL,
    );
  }

  /** `POST /oauth/handoff`: результат входа по `state` — один раз; пока вход не завершён — `authorization_pending`. */
  async handoff(body: Record<string, unknown>) {
    const clientId = body.client_id;
    const state = body.state;
    if (
      typeof clientId !== 'string' ||
      typeof state !== 'string' ||
      state.length < 16 ||
      state.length > 512 ||
      !this.client(clientId)
    )
      throw new OAuthError(
        400,
        'invalid_request',
        'invalid_request',
        'client_id and state are required',
      );
    const r = await this.store.take<Record<string, string>>(
      'handoff',
      handoffKey(clientId, state),
    );
    if (!r)
      throw new OAuthError(
        400,
        'authorization_pending',
        'authorization_pending',
        'sign-in is not finished yet',
      );
    return r;
  }
}

function handoffKey(clientId: string, state: string): string {
  return createHash('sha256').update(`${clientId}\n${state}`).digest('hex');
}

function withQuery(uri: string, q: Record<string, string>): string {
  const sep = uri.includes('?') ? '&' : '?';
  return uri + sep + new URLSearchParams(q).toString();
}
