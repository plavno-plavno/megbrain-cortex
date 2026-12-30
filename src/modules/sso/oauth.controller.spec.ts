import type { FastifyReply } from 'fastify';
import type { DynamicClientsService } from './dynamic-clients.service';
import { OAuthController } from './oauth.controller';
import type { AuthorizeParams, SsoService } from './sso.service';

describe('Google sign-in page', () => {
  const providerUrl =
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=test&state=abc';
  const controller = new OAuthController(
    {
      oidcEnabled: true,
      googleEnabled: true,
      validate: jest.fn().mockResolvedValue({}),
      startOidc: jest.fn().mockResolvedValue(providerUrl),
    } as unknown as SsoService,
    {} as DynamicClientsService,
  );

  it.each([
    ['ru', 'Войти через Google', 'Вход администратора'],
    ['en', 'Sign in with Google', 'Operator sign-in'],
  ])(
    'keeps both sign-in paths accessible in %s',
    async (lang, label, operator) => {
      const send = jest.fn();
      const reply = {
        status: jest.fn().mockReturnThis(),
        header: jest.fn().mockReturnThis(),
        send,
      } as unknown as FastifyReply;
      await controller.authorize(
        { client_id: 'web', ui_locales: lang } as AuthorizeParams & {
          ui_locales: string;
        },
        reply,
      );
      const html = send.mock.calls[0][0];
      expect(html).toContain(
        'href="https://accounts.google.com/o/oauth2/v2/auth?client_id=test&amp;state=abc"',
      );
      expect(html).toContain('src="/oauth/assets/google-g.png"');
      expect(html).toContain(`alt="">${label}</a>`);
      expect(html).toContain(
        `href="/oauth/authorize?client_id=web&amp;ui_locales=${lang}&amp;local=1">${operator}</a>`,
      );
    },
  );
});
