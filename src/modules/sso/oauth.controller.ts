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
import { Public } from '@utils/decorators/public-route.decorator';
import {
  AuthorizeParams,
  AuthorizeRequestError,
  SsoService,
} from './sso.service';

const esc = (s: string) =>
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
  `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${formTargets.join(' ')}; frame-ancestors 'none'`;

function page(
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
    .send(
      `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>megabrain — вход</title>` +
        `<style>body{font-family:system-ui,sans-serif;max-width:360px;margin:12vh auto;padding:0 16px}` +
        `input,button{width:100%;padding:8px;margin:6px 0;box-sizing:border-box}.e{color:#b00}</style></head>` +
        `<body>${body}</body></html>`,
    );
}

function loginForm(id: string, error?: string) {
  return (
    `<h1>megabrain</h1><p>Вход в организацию</p>` +
    (error ? `<p class="e">${esc(error)}</p>` : '') +
    `<form method="post" action="/oauth/login">` +
    `<input type="hidden" name="request" value="${esc(id)}">` +
    `<input name="email" type="email" placeholder="E-mail" autocomplete="username" required>` +
    `<input name="password" type="password" placeholder="Пароль" autocomplete="current-password" required>` +
    `<button type="submit">Войти</button></form>`
  );
}

/** OAuth-адреса cortex для клиентов: `/oauth/authorize`, `/oauth/callback`, `/oauth/login`, `/oauth/token`. */
@ApiTags('OAuth')
@Controller({ path: 'oauth', version: VERSION_NEUTRAL })
export class OAuthController {
  constructor(private readonly sso: SsoService) {}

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
