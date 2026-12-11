import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Param,
  Post,
  Query,
  Request,
  Res,
  VERSION_NEUTRAL,
  Headers,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Public } from '@utils/decorators/public-route.decorator';
import { parseUserRef } from '@utils/ids/external-id';
import { Internal } from '@modules/technical-accounts/internal.decorator';
import { InternalError } from '@modules/technical-accounts/internal-error';
import { esc, page } from '@modules/sso/oauth.controller';
import { pageT, pickLanguage } from '@modules/sso/page-i18n';
import { User } from '@usersModule/entities/user.entity';
import { MailboxError, MailboxService } from './mailbox.service';

const PROVIDER_NAME = { google: 'Gmail', microsoft: 'Outlook' } as const;

/** Connecting user's own mailbox for notifications. */
@ApiBearerAuth()
@ApiTags('Profile')
@Controller({ path: 'me/mailbox', version: '1' })
export class MyMailboxController {
  constructor(private readonly mailbox: MailboxService) {}

  /** Start connection: provider sign-in URL for the client to open in a browser. */
  @Post(':provider/start')
  @HttpCode(200)
  async start(
    @Request() req: { user: User },
    @Param('provider') provider: string,
  ) {
    try {
      return await this.mailbox.start(req.user.id, provider);
    } catch (e) {
      if (e instanceof MailboxError)
        throw new HttpException({ code: e.code, message: e.message }, 422);
      throw e;
    }
  }

  @Delete()
  @HttpCode(204)
  async disconnect(@Request() req: { user: User }) {
    await this.mailbox.disconnect(req.user.id);
  }
}

/** User callback from Google or Microsoft after signing in to the mailbox. */
@ApiTags('OAuth')
@Controller({ path: 'oauth/mailbox', version: VERSION_NEUTRAL })
export class MailboxCallbackController {
  constructor(private readonly mailbox: MailboxService) {}

  @Public()
  @Get(':provider/callback')
  async callback(
    @Param('provider') provider: string,
    @Query() q: { code?: string; state?: string; error?: string },
    @Res() reply: FastifyReply,
    @Headers('accept-language') acceptLanguage?: string,
  ) {
    const lang = pickLanguage(undefined, acceptLanguage);
    const t = pageT(lang);
    try {
      const a = await this.mailbox.callback(provider, q);
      return page(
        reply,
        200,
        `<p class="r" style="--d:1.2s">${t('Готово! {provider} {address} подключён для уведомлений.', { provider: PROVIDER_NAME[a.provider], address: `<b>${esc(a.address)}</b>` })}</p>` +
          `<p class="r" style="--d:1.35s">${t('Можно закрыть эту вкладку и вернуться в megabrain.')}</p>`,
        [],
        lang,
      );
    } catch (e) {
      if (!(e instanceof MailboxError)) throw e;
      const text =
        e.code === 'access_denied'
          ? 'Доступ не выдан — почта не подключена. Вернитесь в megabrain и попробуйте ещё раз.'
          : e.code === 'no_refresh_token'
            ? 'Провайдер не разрешил отправку писем без вашего участия. Попробуйте подключить ещё раз и подтвердите все разрешения.'
            : 'Не получилось подключить почту. Вернитесь в megabrain и начните заново.';
      return page(reply, 400, `<p class="e">${esc(t(text))}</p>`, [], lang);
    }
  }
}

/** User mailbox access token for megabrain-core. */
@ApiTags('Internal')
@Controller({ path: 'internal/v1/users', version: VERSION_NEUTRAL })
export class InternalMailboxController {
  constructor(private readonly mailbox: MailboxService) {}

  @Get(':userId/mailbox-token')
  @Internal('internal:runtime')
  async token(@Param('userId') userId: string) {
    const id = parseUserRef(userId);
    if (!id) throw new InternalError(404, 'not_found', 'user not found');
    return this.mailbox.token(id);
  }
}
