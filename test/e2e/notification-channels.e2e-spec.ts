import request from 'supertest';
import { DataSource } from 'typeorm';
import { CortexEvent } from '@megabrain/contracts/cortex';
import { OutboxEvent } from '../../src/modules/outbox/outbox-event.entity';
import { MailAccount } from '../../src/modules/mailbox/mail-account.entity';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import {
  createUser,
  freePort,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import {
  startTestMailProvider,
  TestMailProvider,
} from '../utils/test-mail-provider';
import { startTestVault, TestVault } from '../utils/test-vault';

const bearer = { type: 'bearer' } as const;

describe('notification-setup-wizard: подключение почты и подтверждение номера', () => {
  let t: TestApp;
  let bare: TestApp;
  let mail: TestMailProvider;
  let vault: TestVault;
  let runtime: string;
  beforeAll(async () => {
    mail = await startTestMailProvider();
    vault = await startTestVault();
    const port = await freePort();
    t = await startApp(
      {
        CORTEX_PUBLIC_URL: `http://127.0.0.1:${port}`,
        CORTEX_VAULT_ADDR: vault.address,
        CORTEX_VAULT_TOKEN: vault.token,
        CORTEX_GOOGLE_CLIENT_ID: 'google-test',
        CORTEX_GOOGLE_CLIENT_SECRET: 'google-test-secret',
        CORTEX_GOOGLE_AUTHORIZE_URL: `${mail.url}/authorize`,
        CORTEX_GOOGLE_TOKEN_URL: `${mail.url}/token`,
        CORTEX_MICROSOFT_CLIENT_ID: undefined,
      },
      port,
    );
    // Setup without provider or storage configuration.
    bare = await startApp({
      CORTEX_VAULT_ADDR: undefined,
      CORTEX_GOOGLE_CLIENT_ID: undefined,
      CORTEX_MICROSOFT_CLIENT_ID: undefined,
    });
    runtime = (
      await t.app
        .get(TechnicalAccountsService)
        .upsert(unique('runtime'), ['internal:runtime'])
    ).token;
  });
  afterAll(async () => {
    await t.close();
    await bare.close();
    await mail.close();
    await vault.close();
  });

  const employee = async (app = t) => {
    const u = await createUser(app);
    return {
      id: u.user.id as number,
      token: (await login(app, u.email, u.password)).token,
    };
  };
  /** Completes login at the provider: browser follows redirects to the cortex page. */
  const connect = async (token: string, provider = 'google') => {
    const start = await request(t.url)
      .post(`/api/v1/me/mailbox/${provider}/start`)
      .auth(token, bearer);
    expect(start.status).toBe(200);
    const atProvider = await fetch(start.body.url, { redirect: 'manual' });
    const back = atProvider.headers.get('location') as string;
    expect(back.startsWith(`${t.url}/oauth/mailbox/${provider}/callback`)).toBe(
      true,
    );
    const page = await fetch(back);
    return {
      start,
      page,
      html: await page.text(),
      authorize: new URL(start.body.url),
    };
  };
  const events = async (type: string) =>
    (await t.app.get(DataSource).getRepository(OutboxEvent).find())
      .map((e) => e.payload as unknown as CortexEvent)
      .filter((e) => e.type === type);

  describe('подключение почтового ящика', () => {
    it('Подключение Gmail: ящик подключён, токен — только в хранилище, core получает токен доступа', async () => {
      const u = await employee();
      mail.login('Ivan.Petrov@gmail.test');
      const { page, html, authorize } = await connect(u.token);
      expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authorize.searchParams.get('scope')).toContain('gmail.send');
      expect(authorize.searchParams.get('access_type')).toBe('offline');
      expect(page.status).toBe(200);
      expect(html).toContain('ivan.petrov@gmail.test');
      expect(html).toContain('Готово');

      const me = await request(t.url)
        .get('/api/v1/me/notifications')
        .auth(u.token, bearer);
      expect(me.body.mailbox).toEqual({
        provider: 'google',
        address: 'ivan.petrov@gmail.test',
        state: 'connected',
      });
      expect(me.body.mailProviders).toEqual(['google']);

      const row = await t.app
        .get(DataSource)
        .getRepository(MailAccount)
        .findOneByOrFail({ user: { id: u.id } });
      expect(JSON.stringify(row)).not.toMatch(/refresh/i);
      expect(vault.data.get(row.secretPath)?.refresh_token).toBeTruthy();

      const c = await request(t.url)
        .get(`/internal/v1/users/user:${u.id}/contacts`)
        .auth(runtime, bearer);
      expect(c.body.mailbox).toEqual({
        provider: 'google',
        address: 'ivan.petrov@gmail.test',
        state: 'connected',
      });

      const tok = await request(t.url)
        .get(`/internal/v1/users/user:${u.id}/mailbox-token`)
        .auth(runtime, bearer);
      expect(tok.status).toBe(200);
      expect(tok.body).toMatchObject({
        state: 'connected',
        provider: 'google',
        address: 'ivan.petrov@gmail.test',
      });
      expect(tok.body.accessToken).toMatch(/^at-/);
      expect(Date.parse(tok.body.expiresAt)).toBeGreaterThan(Date.now());
    });

    it('Провайдер не настроен: Outlook не предлагается и не подключается; без хранилища провайдеров нет', async () => {
      const u = await employee();
      const ms = await request(t.url)
        .post('/api/v1/me/mailbox/microsoft/start')
        .auth(u.token, bearer);
      expect(ms.status).toBe(422);
      expect(ms.body.code).toBe('provider_unavailable');
      const b = await employee(bare);
      const me = await request(bare.url)
        .get('/api/v1/me/notifications')
        .auth(b.token, bearer);
      expect(me.body.mailProviders).toEqual([]);
      expect(
        (
          await request(bare.url)
            .post('/api/v1/me/mailbox/google/start')
            .auth(b.token, bearer)
        ).status,
      ).toBe(422);
    });

    it('Пользователь отказал в доступе: ящик не подключён, страница объясняет', async () => {
      const u = await employee();
      mail.login(null);
      const { page, html } = await connect(u.token);
      expect(page.status).toBe(400);
      expect(html).toContain('Доступ не выдан');
      const me = await request(t.url)
        .get('/api/v1/me/notifications')
        .auth(u.token, bearer);
      expect(me.body.mailbox).toBeNull();
    });

    it('без offline-доступа ящик не подключается; повтор state отвергается', async () => {
      const u = await employee();
      mail.login('x@gmail.test');
      mail.withholdRefresh(true);
      try {
        const { page } = await connect(u.token);
        expect(page.status).toBe(400);
      } finally {
        mail.withholdRefresh(false);
      }
      expect(
        (
          await request(t.url)
            .get('/api/v1/me/notifications')
            .auth(u.token, bearer)
        ).body.mailbox,
      ).toBeNull();
      const forged = await fetch(
        `${t.url}/oauth/mailbox/google/callback?state=forged&code=x`,
      );
      expect(forged.status).toBe(400);
    });

    it('Доступ отозван у провайдера: ящик требует повторного входа, токен не выдаётся', async () => {
      const u = await employee();
      mail.login('revoked@gmail.test');
      await connect(u.token);
      mail.revokeAll();
      const tok = await request(t.url)
        .get(`/internal/v1/users/user:${u.id}/mailbox-token`)
        .auth(runtime, bearer);
      expect(tok.body).toEqual({
        state: 'reauth_required',
        provider: 'google',
        address: 'revoked@gmail.test',
      });
      const me = await request(t.url)
        .get('/api/v1/me/notifications')
        .auth(u.token, bearer);
      expect(me.body.mailbox.state).toBe('reauth_required');
    });

    it('отключение ящика удаляет секрет; без ящика core получает state none', async () => {
      const u = await employee();
      mail.login('bye@gmail.test');
      await connect(u.token);
      const row = await t.app
        .get(DataSource)
        .getRepository(MailAccount)
        .findOneByOrFail({ user: { id: u.id } });
      await request(t.url)
        .delete('/api/v1/me/mailbox')
        .auth(u.token, bearer)
        .expect(204);
      expect(vault.data.has(row.secretPath)).toBe(false);
      const tok = await request(t.url)
        .get(`/internal/v1/users/user:${u.id}/mailbox-token`)
        .auth(runtime, bearer);
      expect(tok.body).toEqual({ state: 'none' });
    });

    it('токен ящика — только технической учётке', async () => {
      const u = await employee();
      expect(
        (
          await request(t.url)
            .get(`/internal/v1/users/user:${u.id}/mailbox-token`)
            .auth(u.token, bearer)
        ).status,
      ).toBe(401);
    });
  });

  describe('подтверждение номера WhatsApp', () => {
    const startV = (token: string, phone = '+375291234567') =>
      request(t.url)
        .post('/api/v1/me/phone/verification')
        .auth(token, bearer)
        .send({ phone });
    const codeOf = async (userId: number, vid: string) =>
      (
        await request(t.url)
          .get(`/internal/v1/users/user:${userId}/phone-verifications/${vid}`)
          .auth(runtime, bearer)
      ).body;
    const confirm = (token: string, verificationId: string, code: string) =>
      request(t.url)
        .post('/api/v1/me/phone/verification/confirm')
        .auth(token, bearer)
        .send({ verificationId, code });

    it('Верный код: номер сохранён, WhatsApp доступен; в событии нет номера и кода', async () => {
      const u = await employee();
      const v = await startV(u.token, '+48 512 345 678');
      expect(v.status).toBe(201);
      const d = await codeOf(u.id, v.body.verificationId);
      expect(d).toEqual({
        phone: '+48512345678',
        code: expect.stringMatching(/^\d{6}$/),
      });
      const ev = (await events('user.phone_verification_requested')).find(
        (e) =>
          e.type === 'user.phone_verification_requested' &&
          e.verificationId === v.body.verificationId,
      );
      expect(ev).toBeDefined();
      expect(JSON.stringify(ev)).not.toContain('512345678');
      expect(JSON.stringify(ev)).not.toContain(d.code);
      const ok = await confirm(u.token, v.body.verificationId, d.code);
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({
        phone: '+48512345678',
        whatsappAvailable: true,
      });
      // Code is single-use.
      expect(
        (await confirm(u.token, v.body.verificationId, d.code)).body.code,
      ).toBe('not_found');
    });

    it('Неверный код пять раз: проверка закрыта, номер не сохранён', async () => {
      const u = await employee();
      const v = await startV(u.token);
      const d = await codeOf(u.id, v.body.verificationId);
      const wrong = d.code === '000000' ? '111111' : '000000';
      for (let i = 1; i <= 4; i++) {
        const r = await confirm(u.token, v.body.verificationId, wrong);
        expect(r.body).toMatchObject({
          code: 'wrong_code',
          attemptsLeft: 5 - i,
        });
      }
      expect(
        (await confirm(u.token, v.body.verificationId, wrong)).body.code,
      ).toBe('too_many_attempts');
      expect(
        (await confirm(u.token, v.body.verificationId, d.code)).body.code,
      ).toBe('not_found');
      const me = await request(t.url)
        .get('/api/v1/me/notifications')
        .auth(u.token, bearer);
      expect(me.body.phone).toBeNull();
    });

    it('новый код — не чаще раза в минуту; неверный формат отклоняется', async () => {
      const u = await employee();
      expect((await startV(u.token)).status).toBe(201);
      const again = await startV(u.token);
      expect(again.status).toBe(429);
      expect(again.body.code).toBe('too_soon');
      const v = await employee();
      expect((await startV(v.token, '8029123')).body.code).toBe(
        'invalid_phone',
      );
    });

    it('Сохранение номера без кода отклоняется; чужую проверку не подтвердить', async () => {
      const u = await employee();
      const put = await request(t.url)
        .put('/api/v1/me/notifications')
        .auth(u.token, bearer)
        .send({ phone: '+375291234567', channel: 'whatsapp' });
      expect(put.status).toBe(422);
      expect(put.body.code).toBe('phone_requires_verification');
      const other = await employee();
      const v = await startV(u.token);
      const d = await codeOf(u.id, v.body.verificationId);
      expect(
        (await confirm(other.token, v.body.verificationId, d.code)).body.code,
      ).toBe('not_found');
      expect((await codeOf(other.id, v.body.verificationId)).code).toBe(
        'not_found',
      );
    });

    it('удаление номера возвращает канал на почту', async () => {
      const u = await employee();
      const v = await startV(u.token);
      await confirm(
        u.token,
        v.body.verificationId,
        (await codeOf(u.id, v.body.verificationId)).code,
      ).expect(200);
      await request(t.url)
        .put('/api/v1/me/notifications')
        .auth(u.token, bearer)
        .send({ channel: 'whatsapp' })
        .expect(200);
      const del = await request(t.url)
        .delete('/api/v1/me/phone')
        .auth(u.token, bearer);
      expect(del.body).toMatchObject({
        phone: null,
        channel: 'email',
        whatsappAvailable: false,
      });
    });
  });

  it('пробное уведомление: событие в outbox, не чаще раза в 30 секунд', async () => {
    const u = await employee();
    expect(
      (
        await request(t.url)
          .post('/api/v1/me/notifications/test')
          .auth(u.token, bearer)
      ).status,
    ).toBe(202);
    expect(
      (
        await request(t.url)
          .post('/api/v1/me/notifications/test')
          .auth(u.token, bearer)
      ).status,
    ).toBe(429);
    const ev = (await events('user.test_notification_requested')).filter(
      (e) =>
        e.type === 'user.test_notification_requested' &&
        e.userId === `user:${u.id}`,
    );
    expect(ev).toHaveLength(1);
  });
});
