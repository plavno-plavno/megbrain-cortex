import { GoogleAccessRequired } from './google-approval';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
  VERSION_NEUTRAL,
  Headers,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { DynamicClientsService } from './dynamic-clients.service';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Public } from '@utils/decorators/public-route.decorator';
import { loginPageHtml } from './login-page';
import { pageT, pickLanguage } from './page-i18n';
import {
  AuthorizeParams,
  AuthorizeRedirect,
  AuthorizeRequestError,
  LoginThrottledError,
  SsoService,
} from './sso.service';

export const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ] as string,
  );

/**
 * `form-action` also applies to redirects after form submission: without client redirect URIs,
 * Chrome silently blocks navigating to `megabrain://auth/callback` after login.
 */
const csp = (formTargets: readonly string[] = []) =>
  `default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; img-src 'self'; form-action 'self' ${formTargets.join(' ')}; frame-ancestors 'none'`;

export function page(
  reply: FastifyReply,
  status: number,
  body: string,
  formTargets: readonly string[] = [],
  lang = 'ru',
) {
  return reply
    .status(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header('content-security-policy', csp(formTargets))
    .header('cache-control', 'no-store')
    .header('x-frame-options', 'DENY')
    .send(loginPageHtml(body, lang));
}

function demoCredentials(): { email?: string; password?: string } | undefined {
  if (process.env.NODE_ENV === 'production') return undefined;
  const email = process.env.CORTEX_OAUTH_DEFAULT_EMAIL?.trim();
  const password = process.env.CORTEX_OAUTH_DEFAULT_PASSWORD;
  if (!email && !password) return undefined;
  return { email, password };
}

function loginForm(
  id: string,
  lang: string,
  error?: string,
  byLogin = false,
  defaults?: { email?: string; password?: string },
) {
  const t = pageT(lang);
  const emailVal = defaults?.email ? ` value="${esc(defaults.email)}"` : '';
  const passwordVal = defaults?.password
    ? ` value="${esc(defaults.password)}"`
    : '';
  return (
    `<p class="r" style="--d:1.2s">${t('Вход в организацию')}</p>` +
    (error ? `<p class="e">${esc(t(error))}</p>` : '') +
    `<form class="r" style="--d:1.35s" method="post" action="/oauth/login">` +
    `<input type="hidden" name="request" value="${esc(id)}">` +
    `<input type="hidden" name="lang" value="${esc(lang)}">` +
    // With AD password login, the field also accepts a domain username (`ivanov`, `ivanov@corp.local`).
    `<div class="f"><input id="email" name="email" type="${byLogin ? 'text' : 'email'}" placeholder=" " autocomplete="username"${emailVal} required><label for="email">${byLogin ? t('E-mail или логин') : 'E-mail'}</label></div>` +
    `<div class="f"><input id="password" name="password" type="password" placeholder=" " autocomplete="current-password"${passwordVal} required><label for="password">${t('Пароль')}</label></div>` +
    `<button type="submit">${t('Войти')}</button></form>`
  );
}

/**
 * Return to app after login. For http(s) URLs, standard redirect. For custom scheme URLs
 * (`megabrain://auth/callback`), render "Signed in" page: Chrome does not always launch the app on
 * a post-form redirect and silently stays on the page, whereas clicking a button is a user gesture
 * that the browser always honors. An automatic attempt remains via meta refresh.
 */
export function returnToApp(
  reply: FastifyReply,
  url: string,
  status: 302 | 303,
  lang: string,
) {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return reply.redirect(url, status);
  }
  if (u.protocol === 'http:' || u.protocol === 'https:')
    return reply.redirect(url, status);
  const t = pageT(lang);
  const action = `${u.protocol}//${u.host}${u.pathname}`;
  const inputs = [...u.searchParams]
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join('');
  return page(
    reply,
    200,
    `<meta http-equiv="refresh" content="0;url=${esc(url)}">` +
      `<p class="r" style="--d:1.2s">${esc(t('Вход выполнен'))}</p>` +
      `<p class="r" style="--d:1.25s">${esc(t('Если приложение не открылось само, нажмите кнопку.'))}</p>` +
      `<form class="r" style="--d:1.3s" method="get" action="${esc(action)}" data-testid="return-to-app">${inputs}` +
      `<button type="submit">${esc(t('Открыть Meridian0'))}</button></form>`,
    [action],
    lang,
  );
}

/** Login request error: known text is localized, technical reason goes into details. */
function requestError(e: Error, lang: string) {
  const t = pageT(lang);
  const known = /[А-Яа-яЁё]/.test(e.message);
  return known
    ? `<p class="e">${esc(t(e.message))}</p>`
    : `<p class="e">${esc(t('Не удалось начать вход. Начните заново в приложении.'))}</p><p>${esc(e.message)}</p>`;
}

/** MCP client consent screen: who requests access and what they receive (cortex-mcp-server, "Access Consent"). */
function consentForm(
  id: string,
  lang: string,
  c: { clientName: string; redirectUri: string },
) {
  const t = pageT(lang);
  return (
    `<p class="r" style="--d:1.2s"><span class="c">${esc(c.clientName)}</span> ${esc(t('получит право управлять cortex от вашего имени в пределах ваших прав.'))}</p>` +
    `<p class="r u" style="--d:1.3s">${esc(t('Адрес возврата: {uri}', { uri: c.redirectUri }))}</p>` +
    `<form class="r" style="--d:1.35s" method="post" action="/oauth/consent">` +
    `<input type="hidden" name="request" value="${esc(id)}">` +
    `<input type="hidden" name="lang" value="${esc(lang)}">` +
    `<button type="submit" name="decision" value="allow">${t('Разрешить')}</button>` +
    `<button class="s" type="submit" name="decision" value="deny">${t('Отклонить')}</button></form>`
  );
}

/** Wave video for the login page wordmark. */
const WAVE_FILE = join(__dirname, '..', '..', '..', 'assets', 'login-wave.mp4');
const MASK_FILE = join(__dirname, '..', '..', '..', 'assets', 'logo-mask.png');
// Official Google G from https://developers.google.com/static/identity/images/g-logo.png
const GOOGLE_FILE = join(__dirname, '..', '..', '..', 'assets', 'google-g.png');
let googleLogo: Promise<Buffer> | undefined;
let mask: Promise<Buffer> | undefined;
let wave: Promise<Buffer> | undefined;

async function sendPng(reply: FastifyReply, image: Promise<Buffer>) {
  return reply
    .header('content-type', 'image/png')
    .header('cache-control', 'public, max-age=86400')
    .header('x-content-type-options', 'nosniff')
    .send(await image);
}

/** cortex OAuth endpoints for clients: `/oauth/authorize`, `/oauth/callback`, `/oauth/login`, `/oauth/token`. */
@ApiTags('OAuth')
@Controller({ path: 'oauth', version: VERSION_NEUTRAL })
export class OAuthController {
  constructor(
    private readonly sso: SsoService,
    private readonly clients: DynamicClientsService,
  ) {}

  @Public()
  @Get('assets/logo-mask.png')
  async logoMask(@Res() reply: FastifyReply) {
    return sendPng(reply, (mask ??= readFile(MASK_FILE)));
  }

  @Public()
  @Get('assets/google-g.png')
  async googleMark(@Res() reply: FastifyReply) {
    return sendPng(reply, (googleLogo ??= readFile(GOOGLE_FILE)));
  }

  @Public()
  @Get('assets/login-wave.mp4')
  async wave(@Res() reply: FastifyReply) {
    wave ??= readFile(WAVE_FILE);
    return reply
      .header('content-type', 'video/mp4')
      .header('cache-control', 'public, max-age=86400')
      .header('x-content-type-options', 'nosniff')
      .send(await wave);
  }

  @Public()
  @Get('authorize')
  async authorize(
    @Query() q: AuthorizeParams & { local?: string; ui_locales?: string },
    @Res() reply: FastifyReply,
    @Headers('accept-language') acceptLanguage?: string,
  ) {
    const lang = pickLanguage(q.ui_locales, acceptLanguage);
    let pending;
    try {
      pending = await this.sso.validate(q);
    } catch (e) {
      if (e instanceof AuthorizeRedirect) return reply.redirect(e.url, 302);
      if (e instanceof AuthorizeRequestError)
        return page(reply, 400, requestError(e, lang), [], lang);
      throw e;
    }
    // Local form: without OIDC, for everyone; with OIDC, only via explicit `local=1` and allows operators only.
    if (!this.sso.oidcEnabled || q.local === '1') {
      return page(
        reply,
        200,
        loginForm(
          await this.sso.startLocal(pending),
          lang,
          undefined,
          await this.sso.directoryLoginEnabled(),
          demoCredentials(),
        ),
        this.sso.formActionSources(pending),
        lang,
      );
    }
    try {
      const url = await this.sso.startOidc(pending);
      if (this.sso.googleEnabled) {
        const local = new URLSearchParams();
        for (const [k, v] of Object.entries(q))
          if (typeof v === 'string') local.set(k, v);
        local.set('local', '1');
        const google =
          lang === 'ru' ? 'Войти через Google' : 'Sign in with Google';
        const operator =
          lang === 'ru' ? 'Вход администратора' : 'Operator sign-in';
        return page(
          reply,
          200,
          `<a class="google-signin" href="${esc(url)}">` +
            `<img src="/oauth/assets/google-g.png" width="20" height="20" alt="">${google}</a>` +
            `<p style="margin-top:22px"><a style="color:inherit" href="/oauth/authorize?${esc(local.toString())}">${operator}</a></p>`,
          [],
          lang,
        );
      }
      return reply.redirect(url, 302);
    } catch {
      return reply.redirect(
        this.sso.redirectWithError(
          pending,
          'temporarily_unavailable',
          'identity provider unavailable',
        ),
        302,
      );
    }
  }

  @Public()
  @Get('callback')
  async callback(
    @Query() q: { code?: string; state?: string; error?: string },
    @Res() reply: FastifyReply,
    @Headers('accept-language') acceptLanguage?: string,
  ) {
    try {
      return returnToApp(
        reply,
        await this.sso.callback(q),
        302,
        pickLanguage(undefined, acceptLanguage),
      );
    } catch (e) {
      const lang = pickLanguage(undefined, acceptLanguage);
      if (e instanceof GoogleAccessRequired) {
        const message = e.pending
          ? lang === 'ru'
            ? 'Заявка отправлена администратору. После одобрения снова войдите в Meridian.'
            : 'Request pending. Sign in again after your administrator approves access.'
          : lang === 'ru'
            ? 'Доступ закрыт. Обратитесь к администратору.'
            : 'Access denied. Contact your administrator.';
        return page(
          reply,
          e.pending ? 200 : 403,
          `<p>${message}</p>`,
          [],
          lang,
        );
      }
      if (e instanceof AuthorizeRequestError)
        return page(reply, 400, requestError(e, lang), [], lang);
      throw e;
    }
  }

  @Public()
  @Post('login')
  async login(
    @Body()
    b: { request?: string; email?: string; password?: string; lang?: string },
    @Res() reply: FastifyReply,
    @Headers('accept-language') acceptLanguage?: string,
  ) {
    const lang = pickLanguage(b.lang, acceptLanguage);
    // CSP for re-rendering the form and post-submit redirect: MCP client redirect URI is taken from the request.
    const pending = await this.sso.peekLocal(b.request ?? '');
    try {
      const url = await this.sso.localLogin(
        b.request ?? '',
        b.email ?? '',
        b.password ?? '',
      );
      if (url) return returnToApp(reply, url, 303, lang);
      return page(
        reply,
        401,
        loginForm(
          b.request ?? '',
          lang,
          'Неверный e-mail или пароль',
          await this.sso.directoryLoginEnabled(),
          b.email ? { email: b.email } : undefined,
        ),
        this.sso.formActionSources(pending ?? undefined),
        lang,
      );
    } catch (e) {
      if (e instanceof AuthorizeRequestError)
        return page(reply, 400, requestError(e, lang), [], lang);
      if (e instanceof LoginThrottledError)
        return page(
          reply,
          429,
          loginForm(
            b.request ?? '',
            lang,
            e.message,
            await this.sso.directoryLoginEnabled(),
            b.email ? { email: b.email } : undefined,
          ),
          this.sso.formActionSources(pending ?? undefined),
          lang,
        );
      throw e;
    }
  }

  @Public()
  @Get('consent')
  async consent(
    @Query() q: { request?: string; lang?: string },
    @Res() reply: FastifyReply,
    @Headers('accept-language') acceptLanguage?: string,
  ) {
    const lang = pickLanguage(q.lang, acceptLanguage);
    try {
      const c = await this.sso.consentRequest(q.request ?? '');
      return page(
        reply,
        200,
        consentForm(q.request ?? '', lang, c),
        this.sso.formActionSources({
          redirectUri: c.redirectUri,
          dynamic: true,
        }),
        lang,
      );
    } catch (e) {
      if (e instanceof AuthorizeRequestError)
        return page(reply, 400, requestError(e, lang), [], lang);
      throw e;
    }
  }

  @Public()
  @Post('consent')
  async decide(
    @Body() b: { request?: string; decision?: string; lang?: string },
    @Res() reply: FastifyReply,
    @Headers('accept-language') acceptLanguage?: string,
  ) {
    const lang = pickLanguage(b.lang, acceptLanguage);
    try {
      return reply.redirect(
        await this.sso.consentDecide(b.request ?? '', b.decision === 'allow'),
        303,
      );
    } catch (e) {
      if (e instanceof AuthorizeRequestError)
        return page(reply, 400, requestError(e, lang), [], lang);
      throw e;
    }
  }

  /** Dynamic public client registration (RFC 7591) — for MCP clients. */
  @Public()
  @Post('register')
  @HttpCode(201)
  register(@Body() body: unknown, @Req() req: FastifyRequest) {
    return this.clients.register(body ?? {}, req.ip);
  }

  @Public()
  @Post('handoff')
  @HttpCode(200)
  handoff(@Body() body: Record<string, unknown>) {
    return this.sso.handoff(body ?? {});
  }

  @Public()
  @Post('token')
  @HttpCode(200)
  token(@Body() body: Record<string, unknown>) {
    return this.sso.token(body ?? {});
  }
}
