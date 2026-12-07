import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Res,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Public } from '@utils/decorators/public-route.decorator';
import { loginPageHtml } from './login-page';
import {
  AuthorizeParams,
  AuthorizeRequestError,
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
 * `form-action` действует и на переадресацию после отправки формы: без адресов возврата клиентов
 * Chrome молча блокирует переход на `megabrain://auth/callback` после входа.
 */
const csp = (formTargets: readonly string[] = []) =>
  `default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; form-action 'self' ${formTargets.join(' ')}; frame-ancestors 'none'`;

export function page(
  reply: FastifyReply,
  status: number,
  body: string,
  formTargets: readonly string[] = [],
) {
  return reply
    .status(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header('content-security-policy', csp(formTargets))
    .header('cache-control', 'no-store')
    .header('x-frame-options', 'DENY')
    .send(loginPageHtml(body));
}

function loginForm(id: string, error?: string) {
  return (
    `<p class="r" style="--d:1.2s">Вход в организацию</p>` +
    (error ? `<p class="e">${esc(error)}</p>` : '') +
    `<form class="r" style="--d:1.35s" method="post" action="/oauth/login">` +
    `<input type="hidden" name="request" value="${esc(id)}">` +
    `<div class="f"><input id="email" name="email" type="email" placeholder=" " autocomplete="username" required><label for="email">E-mail</label></div>` +
    `<div class="f"><input id="password" name="password" type="password" placeholder=" " autocomplete="current-password" required><label for="password">Пароль</label></div>` +
    `<button type="submit">Войти</button></form>`
  );
}

/** Видео волны для надписи на странице входа. */
const WAVE_FILE = join(__dirname, '..', '..', '..', 'assets', 'login-wave.mp4');
let wave: Promise<Buffer> | undefined;

/** OAuth-адреса cortex для клиентов: `/oauth/authorize`, `/oauth/callback`, `/oauth/login`, `/oauth/token`. */
@ApiTags('OAuth')
@Controller({ path: 'oauth', version: VERSION_NEUTRAL })
export class OAuthController {
  constructor(private readonly sso: SsoService) {}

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
    @Query() q: AuthorizeParams & { local?: string },
    @Res() reply: FastifyReply,
  ) {
    let pending;
    try {
      pending = this.sso.validate(q);
    } catch (e) {
      if (e instanceof AuthorizeRequestError)
        return page(reply, 400, `<p class="e">${esc(e.message)}</p>`);
      throw e;
    }
    // Локальная форма: без OIDC — для всех; с OIDC — только по явному `local=1`, и пускает лишь оператора.
    if (!this.sso.oidcEnabled || q.local === '1') {
      return page(
        reply,
        200,
        loginForm(await this.sso.startLocal(pending)),
        this.sso.formActionSources(),
      );
    }
    try {
      return reply.redirect(await this.sso.startOidc(pending), 302);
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
  ) {
    try {
      return reply.redirect(await this.sso.callback(q), 302);
    } catch (e) {
      if (e instanceof AuthorizeRequestError)
        return page(reply, 400, `<p class="e">${esc(e.message)}</p>`);
      throw e;
    }
  }

  @Public()
  @Post('login')
  async login(
    @Body() b: { request?: string; email?: string; password?: string },
    @Res() reply: FastifyReply,
  ) {
    try {
      const url = await this.sso.localLogin(
        b.request ?? '',
        b.email ?? '',
        b.password ?? '',
      );
      if (url) return reply.redirect(url, 303);
      return page(
        reply,
        401,
        loginForm(b.request ?? '', 'Неверный e-mail или пароль'),
        this.sso.formActionSources(),
      );
    } catch (e) {
      if (e instanceof AuthorizeRequestError)
        return page(reply, 400, `<p class="e">${esc(e.message)}</p>`);
      throw e;
    }
  }

  @Public()
  @Post('token')
  @HttpCode(200)
  token(@Body() body: Record<string, unknown>) {
    return this.sso.token(body ?? {});
  }
}
