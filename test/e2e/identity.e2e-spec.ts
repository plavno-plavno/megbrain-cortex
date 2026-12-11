import request from 'supertest';
import { DataSource } from 'typeorm';
import { User } from '../../src/modules/users/entities/user.entity';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { StatusEnum } from '../../src/modules/statuses/statuses.enum';
import { PolicyVersionService } from '../../src/modules/policy/policy-version.service';
import { SessionService } from '../../src/modules/session/session.service';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import {
  claimsOf,
  createUser,
  freePort,
  login,
  OPERATOR,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import { startTestIdp, TestIdp } from '../utils/test-idp';
import {
  authorizeUrl,
  DESKTOP,
  followToClient,
  localFormLogin,
  pkce,
  ssoLogin,
  tokenRequest,
} from '../utils/oauth';

const roleByName = (t: TestApp, name: string) =>
  t.app.get(DataSource).getRepository(RoleEntity).findOneByOrFail({ name });

describe('группа 3: вход через OIDC, роли, обновление токена, контакты', () => {
  let idp: TestIdp;
  let t: TestApp;
  beforeAll(async () => {
    idp = await startTestIdp();
    const port = await freePort();
    t = await startApp(
      {
        CORTEX_PUBLIC_URL: `http://127.0.0.1:${port}`,
        CORTEX_OIDC_ISSUER: idp.issuer,
        CORTEX_OIDC_CLIENT_ID: idp.clientId,
        CORTEX_OIDC_CLIENT_SECRET: idp.clientSecret,
        CORTEX_OIDC_GROUP_ROLES: JSON.stringify({
          authors: ['agent-author'],
          secops: ['security-officer'],
        }),
        CORTEX_DEFAULT_ROLE: 'employee',
      },
      port,
    );
  });
  afterAll(async () => {
    await t.close();
    await idp.close();
  });

  const newIdentity = (groups: string[] = []) => ({
    sub: unique('sub'),
    email: `${unique('sso')}@acme.local`,
    given_name: 'Ivan',
    family_name: 'Petrov',
    groups,
  });
  const userOf = (sub: string) =>
    t.app
      .get(DataSource)
      .getRepository(User)
      .findOneOrFail({ where: { ssoSubject: sub } });

  describe('3.1 вход через OIDC', () => {
    it('успешный вход: сессия nova и сессионный токен', async () => {
      const id = newIdentity();
      idp.login(id);
      const r = await ssoLogin(t);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        token_type: 'Bearer',
        user: { tenant: 'acme', email: id.email },
      });
      expect(r.body.user.id).toMatch(/^user:\d+$/);
      const c = claimsOf(r.body.access_token);
      expect(c.sub).toBe(r.body.user.id);
      expect(c.aud).toBe('megabrain-session');
      const me = await request(t.url)
        .get('/api/v1/auth/me')
        .auth(r.body.access_token, { type: 'bearer' });
      expect(me.status).toBe(200);
    });

    it('неверная подпись ID-токена — отказ без подробностей', async () => {
      idp.login(newIdentity());
      idp.forgeSignature(true);
      try {
        const { challenge } = pkce();
        const back = await followToClient(
          authorizeUrl(t, { challenge, state: 'st' }),
        );
        expect(back.get('error')).toBe('access_denied');
        expect(back.get('code')).toBeNull();
        expect(back.get('state')).toBe('st');
      } finally {
        idp.forgeSignature(false);
      }
    });

    it('провайдер отклонил вход', async () => {
      idp.login(null);
      const { challenge } = pkce();
      const back = await followToClient(
        authorizeUrl(t, { challenge, state: 'st2' }),
      );
      expect(back.get('error')).toBe('access_denied');
    });

    it('код одноразовый и связан с PKCE', async () => {
      idp.login(newIdentity());
      const { verifier, challenge } = pkce();
      const back = await followToClient(
        authorizeUrl(t, { challenge, state: 's' }),
      );
      const code = back.get('code') as string;
      const base = {
        grant_type: 'authorization_code',
        code,
        redirect_uri: DESKTOP.redirectUri,
        client_id: DESKTOP.clientId,
      };
      const wrong = await tokenRequest(t, {
        ...base,
        code_verifier: pkce().verifier,
      });
      expect(wrong.status).toBe(400);
      expect(wrong.body.code).toBe('invalid_grant');
      // Failed attempt invalidates the code: brute-forcing the verifier is impossible.
      const again = await tokenRequest(
        t,
        { ...base, code_verifier: verifier },
        true,
      );
      expect(again.status).toBe(400);
    });

    it('незарегистрированный redirect_uri — без переадресации', async () => {
      const { challenge } = pkce();
      const u = authorizeUrl(t, { challenge, state: 's' }).replace(
        encodeURIComponent(DESKTOP.redirectUri),
        encodeURIComponent('https://evil.example/cb'),
      );
      const res = await fetch(u, { redirect: 'manual' });
      expect(res.status).toBe(400);
      expect(res.headers.get('location')).toBeNull();
    });
  });

  describe('3.2 локальный пароль при включённом OIDC', () => {
    it('сотрудник не входит по паролю, оператор входит', async () => {
      const employee = await roleByName(t, 'employee');
      const u = await createUser(t, { roles: [employee] });
      const api = await request(t.url)
        .post('/api/v1/auth/email/login')
        .send({ email: u.email, password: u.password });
      expect(api.status).toBe(422);
      expect(api.body.errors).toEqual({ email: 'localLoginDisabled' });
      const form = await localFormLogin(t, u.email, u.password, true);
      expect(form.tokens).toBeNull();

      await login(t, OPERATOR.email(), OPERATOR.password());
      const op = await localFormLogin(
        t,
        OPERATOR.email(),
        OPERATOR.password(),
        true,
      );
      expect(op.tokens?.status).toBe(200);
    });
  });

  it('форма входа разрешает переадресацию на адрес возврата клиента (CSP form-action)', async () => {
    const { challenge } = pkce();
    const res = await fetch(
      authorizeUrl(t, { challenge, state: 's', local: true }),
    );
    const policy = res.headers.get('content-security-policy') ?? '';
    expect(policy).toMatch(/form-action 'self' megabrain:/);
    expect(policy).not.toContain('*');
  });

  it('после входа в приложение — страница «Вход выполнен» с кнопкой возврата по своей схеме, а не только переадресация', async () => {
    const { challenge } = pkce();
    const first = await fetch(
      authorizeUrl(t, { challenge, state: 'st-1', local: true }),
    );
    const id = /name="request" value="([^"]+)"/.exec(await first.text())?.[1];
    const post = await fetch(`${t.url}/oauth/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        request: id as string,
        email: OPERATOR.email(),
        password: OPERATOR.password(),
      }).toString(),
    });
    expect(post.status).toBe(200);
    expect(post.headers.get('location')).toBeNull();
    expect(post.headers.get('content-security-policy')).toContain(
      "form-action 'self' megabrain://auth/callback",
    );
    const html = await post.text();
    expect(html).toContain('Вход выполнен');
    expect(html).toContain(
      'method="get" action="megabrain://auth/callback" data-testid="return-to-app"',
    );
    expect(html).toContain('<input type="hidden" name="state" value="st-1">');
    expect(html).toMatch(/<input type="hidden" name="code" value="[^"]+">/);
    expect(html).toMatch(
      /<meta http-equiv="refresh" content="0;url=megabrain:\/\/auth\/callback\?code=[^"]+&amp;state=st-1">/,
    );
  });

  it('identity-access: Браузер не открыл приложение — приложение забирает код по state один раз, код меняется на токен', async () => {
    const { verifier, challenge } = pkce();
    const state = 'handoff-state-0123456789';
    const handoff = (s: string) =>
      fetch(`${t.url}/oauth/handoff`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: DESKTOP.clientId, state: s }),
      });
    // Sign-in is not completed yet.
    const early = await handoff(state);
    expect(early.status).toBe(400);
    expect((await early.json()).error).toBe('authorization_pending');

    const first = await fetch(
      authorizeUrl(t, { challenge, state, local: true }),
    );
    const id = /name="request" value="([^"]+)"/.exec(await first.text())?.[1];
    await fetch(`${t.url}/oauth/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        request: id as string,
        email: OPERATOR.email(),
        password: OPERATOR.password(),
      }).toString(),
    });
    // Foreign state receives nothing.
    expect((await handoff('other-state-0123456789')).status).toBe(400);
    const res = await handoff(state);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: string; state: string };
    expect(body.state).toBe(state);
    // Code is not re-issued.
    expect((await handoff(state)).status).toBe(400);
    const tok = await tokenRequest(t, {
      grant_type: 'authorization_code',
      code: body.code,
      code_verifier: verifier,
      redirect_uri: DESKTOP.redirectUri,
      client_id: DESKTOP.clientId,
    });
    expect(tok.status).toBe(200);
  });

  it('язык формы входа: ui_locales, затем Accept-Language, иначе русский; RTL для арабского', async () => {
    const { challenge } = pkce();
    const url = authorizeUrl(t, { challenge, state: 's', local: true });
    const html = async (extra: string, headers: Record<string, string> = {}) =>
      (await fetch(url + extra, { headers })).text();
    const en = await html('&ui_locales=fr%20en');
    expect(en).toContain('<html lang="en" dir="ltr">');
    expect(en).toContain('Sign in to your organization');
    expect(en).toContain('name="lang" value="en"');
    const ar = await html('', { 'accept-language': 'ar-EG,ar;q=0.9' });
    expect(ar).toContain('<html lang="ar" dir="rtl">');
    expect(ar).toContain('كلمة المرور');
    const ru = await html('&ui_locales=xx', { 'accept-language': 'fr' });
    expect(ru).toContain('<html lang="ru" dir="ltr">');
    expect(ru).toContain('Вход в организацию');
    // Invalid password — error in the form language.
    const login = await fetch(`${t.url}/oauth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        request: 'x',
        email: 'a@b.c',
        password: 'p',
        lang: 'de',
      }),
    });
    expect(await login.text()).toContain('<html lang="de" dir="ltr">');
  });

  describe('3.3 первый вход и роли по группам', () => {
    it('первый вход заводит пользователя с ролями по группам', async () => {
      const id = newIdentity(['authors', 'unknown-group']);
      idp.login(id);
      const r = await ssoLogin(t);
      expect(r.status).toBe(200);
      const u = await userOf(id.sub);
      expect(u).toMatchObject({
        email: id.email,
        firstName: 'Ivan',
        lastName: 'Petrov',
        provider: 'oidc',
      });
      expect(u.roles.map((x) => x.name)).toEqual(['agent-author']);
      expect(claimsOf(r.body.access_token).roles).toEqual(['agent-author']);
    });

    it('группа без отображения — роль по умолчанию', async () => {
      const id = newIdentity(['marketing']);
      idp.login(id);
      expect((await ssoLogin(t)).status).toBe(200);
      expect((await userOf(id.sub)).roles.map((x) => x.name)).toEqual([
        'employee',
      ]);
    });

    it('повторный вход пересчитывает роли из групп и повышает версию политики', async () => {
      const id = newIdentity(['authors']);
      idp.login(id);
      await ssoLogin(t);
      const pv = await t.app.get(PolicyVersionService).current();
      idp.login({ ...id, groups: ['secops'] });
      const r = await ssoLogin(t);
      expect(claimsOf(r.body.access_token).roles).toEqual(['security-officer']);
      expect(claimsOf(r.body.access_token).pv).toBeGreaterThan(pv);
      const n = await t.app
        .get(DataSource)
        .getRepository(User)
        .countBy({ ssoSubject: id.sub });
      expect(n).toBe(1);
    });

    it('отключённый пользователь не входит', async () => {
      const id = newIdentity();
      idp.login(id);
      await ssoLogin(t);
      const u = await userOf(id.sub);
      await t.app
        .get(DataSource)
        .getRepository(User)
        .update({ id: u.id }, { status: { id: StatusEnum.inactive } });
      const { challenge } = pkce();
      const back = await followToClient(
        authorizeUrl(t, { challenge, state: 's' }),
      );
      expect(back.get('error')).toBe('access_denied');
    });
  });

  describe('3.4 типовые роли', () => {
    it('на чистой базе пять типовых ролей', async () => {
      const names = (
        await t.app.get(DataSource).getRepository(RoleEntity).find()
      ).map((r) => r.name);
      for (const n of [
        'employee',
        'agent-author',
        'unit-head',
        'client-admin',
        'security-officer',
      ]) {
        expect(names).toContain(n);
      }
    });

    it('офицер безопасности не может загружать и публиковать версии агентов', async () => {
      // Upload route will be added in group 6 (6.4); here we check default role permissions.
      const officer = await t.app
        .get(DataSource)
        .getRepository(RoleEntity)
        .findOneOrFail({
          where: { name: 'security-officer' },
          relations: { permission: true },
        });
      const granted = officer.permission.map((p) => p.description);
      expect(granted).not.toContain('admin:agents:upload');
      expect(granted).not.toContain('admin:agents:publish');
      expect(granted).toContain('admin:devices:revoke');
    });
  });

  describe('3.5 админ-API под admin:*', () => {
    it('сотрудник получает отказ на изменение ролей, состояние не меняется', async () => {
      idp.login(newIdentity());
      const r = await ssoLogin(t);
      const employee = await roleByName(t, 'employee');
      const res = await request(t.url)
        .patch(`/api/v1/roles/${employee.id}`)
        .auth(r.body.access_token, { type: 'bearer' })
        .send({ description: 'hacked' });
      expect(res.status).toBe(403);
      expect((await roleByName(t, 'employee')).description).toBe('Сотрудник');
      const grants = await request(t.url)
        .put(`/api/v1/roles/${employee.id}/grants`)
        .auth(r.body.access_token, { type: 'bearer' })
        .send({ permissions: ['agent:run:x'] });
      expect(grants.status).toBe(403);
    });

    it('администратор клиента меняет роль', async () => {
      const admin = await createUser(t, {
        roles: [await roleByName(t, 'client-admin')],
      });
      // Local admin login is disabled when OIDC is active — obtain token via the provider.
      idp.login({ sub: unique('sub'), email: admin.email, groups: [] });
      const r = await ssoLogin(t);
      const role = await roleByName(t, 'unit-head');
      const res = await request(t.url)
        .patch(`/api/v1/roles/${role.id}`)
        .auth(r.body.access_token, { type: 'bearer' })
        .send({ allowWrite: true, uploadFileTypes: ['.PDF', 'xlsx'] });
      expect(res.status).toBe(200);
      const after = await roleByName(t, 'unit-head');
      expect(after).toMatchObject({
        allowWrite: true,
        uploadFileTypes: ['pdf', 'xlsx'],
      });
    });
  });

  describe('3.7 обновление сессионного токена', () => {
    it('новый токен несёт актуальные роли и версию политики', async () => {
      const id = newIdentity();
      idp.login(id);
      const r = await ssoLogin(t);
      const u = await userOf(id.sub);
      const author = await roleByName(t, 'agent-author');
      const res0 = await createUser(t, {
        roles: [await roleByName(t, 'client-admin')],
      });
      idp.login({ sub: unique('sub'), email: res0.email });
      const admin = await ssoLogin(t);
      const patch = await request(t.url)
        .patch(`/api/v1/users/${u.id}`)
        .auth(admin.body.access_token, { type: 'bearer' })
        .send({ roles: [{ id: author.id }] });
      expect(patch.status).toBe(200);
      const ref = await tokenRequest(t, {
        grant_type: 'refresh_token',
        refresh_token: r.body.refresh_token,
        client_id: DESKTOP.clientId,
      });
      expect(ref.status).toBe(200);
      const c = claimsOf(ref.body.access_token);
      expect(c.roles).toEqual(['agent-author']);
      expect(c.pv).toBeGreaterThan(claimsOf(r.body.access_token).pv);
      // Same path for the nova API.
      const nova = await request(t.url)
        .post('/api/v1/auth/refresh')
        .auth(ref.body.refresh_token, { type: 'bearer' });
      expect(nova.status).toBe(200);
      expect(claimsOf(nova.body.token).roles).toEqual(['agent-author']);
    });

    it('отказ при отозванной сессии', async () => {
      idp.login(newIdentity());
      const r = await ssoLogin(t);
      const sid = Number(claimsOf(r.body.access_token).sid);
      await t.app.get(SessionService).softDelete({ id: sid });
      const ref = await tokenRequest(t, {
        grant_type: 'refresh_token',
        refresh_token: r.body.refresh_token,
        client_id: DESKTOP.clientId,
      });
      expect(ref.status).toBe(401);
      expect(ref.body.code).toBe('session_revoked');
      const nova = await request(t.url)
        .post('/api/v1/auth/refresh')
        .auth(r.body.refresh_token, { type: 'bearer' });
      expect(nova.status).toBe(401);
    });

    it('отказ для отключённого пользователя', async () => {
      const id = newIdentity();
      idp.login(id);
      const r = await ssoLogin(t);
      const u = await userOf(id.sub);
      await t.app
        .get(DataSource)
        .getRepository(User)
        .update({ id: u.id }, { status: { id: StatusEnum.inactive } });
      const ref = await tokenRequest(t, {
        grant_type: 'refresh_token',
        refresh_token: r.body.refresh_token,
        client_id: DESKTOP.clientId,
      });
      expect(ref.status).toBe(401);
      expect(ref.body.code).toBe('user_disabled');
    });
  });

  describe('3.8 контакты для уведомлений', () => {
    let account: string;
    beforeAll(async () => {
      account = (
        await t.app
          .get(TechnicalAccountsService)
          .upsert(unique('runtime'), ['internal:runtime'])
      ).token;
    });

    it('IdP не передал e-mail и номера нет — внешнего канала нет, уведомления только в клиенте', async () => {
      const { email: _omit, ...noEmail } = newIdentity();
      void _omit;
      idp.login(noEmail);
      const r = await ssoLogin(t);
      expect(r.status).toBe(200);
      const auth = { type: 'bearer' } as const;
      const me = await request(t.url)
        .get('/api/v1/me/notifications')
        .auth(r.body.access_token, auth);
      expect(me.body).toMatchObject({ email: null, phone: null });
      const c = await request(t.url)
        .get(`/internal/v1/users/${r.body.user.id}/contacts`)
        .auth(account, auth);
      expect(c.body).toEqual({
        email: null,
        phone: null,
        preferredChannel: null,
        mailbox: null,
      });
    });

    it('пользователь задаёт номер и канал; core получает их по внутреннему API', async () => {
      idp.login(newIdentity());
      const r = await ssoLogin(t);
      const auth = { type: 'bearer' } as const;
      const empty = await request(t.url)
        .get('/api/v1/me/notifications')
        .auth(r.body.access_token, auth);
      expect(empty.body).toMatchObject({
        phone: null,
        channel: 'email',
        whatsappAvailable: false,
      });
      const c0 = await request(t.url)
        .get(`/internal/v1/users/${r.body.user.id}/contacts`)
        .auth(account, auth);
      expect(c0.status).toBe(200);
      expect(c0.body).toEqual({
        email: r.body.user.email,
        phone: null,
        preferredChannel: 'email',
        mailbox: null,
      });

      // Phone number can only be set via code verification (change notification-setup-wizard).
      const direct = await request(t.url)
        .put('/api/v1/me/notifications')
        .auth(r.body.access_token, auth)
        .send({ phone: '+375291234567', channel: 'whatsapp' });
      expect(direct.status).toBe(422);
      expect(direct.body.code).toBe('phone_requires_verification');
      const v = await request(t.url)
        .post('/api/v1/me/phone/verification')
        .auth(r.body.access_token, auth)
        .send({ phone: '+375291234567' });
      expect(v.status).toBe(201);
      const code = await request(t.url)
        .get(
          `/internal/v1/users/${r.body.user.id}/phone-verifications/${v.body.verificationId}`,
        )
        .auth(account, auth);
      await request(t.url)
        .post('/api/v1/me/phone/verification/confirm')
        .auth(r.body.access_token, auth)
        .send({ verificationId: v.body.verificationId, code: code.body.code })
        .expect(200);
      const put = await request(t.url)
        .put('/api/v1/me/notifications')
        .auth(r.body.access_token, auth)
        .send({ channel: 'whatsapp' });
      expect(put.status).toBe(200);
      expect(put.body).toMatchObject({
        phone: '+375291234567',
        channel: 'whatsapp',
        whatsappAvailable: true,
      });
      const c1 = await request(t.url)
        .get(`/internal/v1/users/${r.body.user.id}/contacts`)
        .auth(account, auth);
      expect(c1.body).toEqual({
        email: r.body.user.email,
        phone: '+375291234567',
        preferredChannel: 'whatsapp',
        mailbox: null,
      });
      // Contacts are excluded from tokens.
      const ref = await tokenRequest(t, {
        grant_type: 'refresh_token',
        refresh_token: r.body.refresh_token,
        client_id: DESKTOP.clientId,
      });
      expect(
        Buffer.from(
          ref.body.access_token.split('.')[1],
          'base64url',
        ).toString(),
      ).not.toContain('375291234567');
    });

    it('некорректный номер отклоняется с причиной', async () => {
      idp.login(newIdentity());
      const r = await ssoLogin(t);
      const put = await request(t.url)
        .post('/api/v1/me/phone/verification')
        .auth(r.body.access_token, { type: 'bearer' })
        .send({ phone: '8029123' });
      expect(put.status).toBe(422);
      expect(put.body.code).toBe('invalid_phone');
    });

    it('чужой профиль: номер другому пользователю не задать', async () => {
      const victim = await createUser(t);
      const admin = await createUser(t, {
        roles: [await roleByName(t, 'client-admin')],
      });
      idp.login({ sub: unique('sub'), email: admin.email });
      const r = await ssoLogin(t);
      const res = await request(t.url)
        .patch(`/api/v1/users/${victim.user.id}`)
        .auth(r.body.access_token, { type: 'bearer' })
        .send({ phone: '+375291234567' });
      const after = await t.app
        .get(DataSource)
        .getRepository(User)
        .findOneByOrFail({ id: victim.user.id });
      expect(after.phone).toBeNull();
      expect([200, 400, 422]).toContain(res.status);
    });

    it('без технической учётки — отказ', async () => {
      idp.login(newIdentity());
      const r = await ssoLogin(t);
      const res = await request(t.url)
        .get(`/internal/v1/users/${r.body.user.id}/contacts`)
        .auth(r.body.access_token, { type: 'bearer' });
      expect(res.status).toBe(401);
      expect(
        (
          await request(t.url).get(
            `/internal/v1/users/${r.body.user.id}/contacts`,
          )
        ).status,
      ).toBe(401);
    });
  });
});
