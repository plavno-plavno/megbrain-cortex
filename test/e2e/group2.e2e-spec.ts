import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createPublicKey } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  CAPABILITY_TOKEN_AUDIENCE,
  SESSION_TOKEN_AUDIENCE,
  SessionTokenClaims,
} from '@megabrain/contracts/cortex';
import { KeysService } from '../../src/modules/keys/keys.service';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { PolicyVersionService } from '../../src/modules/policy/policy-version.service';
import { UsersService } from '../../src/modules/users/users.service';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import {
  claimsOf,
  createRole,
  createUser,
  login,
  OPERATOR,
  startApp,
  TestApp,
  unique,
} from '../utils/app';

describe('группа 2: клиент, роли, права, учётки, ключи, версия политики', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.close());

  describe('2.1 один клиент на установку', () => {
    it('токен несёт клиента установки и проходит схему контракта', async () => {
      const { token } = await login(t, OPERATOR.email(), OPERATOR.password());
      const c = claimsOf(token);
      expect(c.tenant).toBe('acme');
      expect(SessionTokenClaims.safeParse(c).success).toBe(true);
      // 3.6: состав токена и срок по умолчанию 1 час.
      expect(c).toMatchObject({
        aud: SESSION_TOKEN_AUDIENCE,
        sub: expect.stringMatching(/^user:\d+$/),
        roles: ['superuser'],
        pv: expect.any(Number),
        sid: expect.any(String),
      });
      expect(c.exp - c.iat).toBe(3600);
      expect(jwt.decode(token, { complete: true })!.header.alg).toBe('ES256');
    });

    it('клиент в запросе игнорируется', async () => {
      const res = await request(t.url)
        .post('/api/v1/auth/email/login?tenant=evil')
        .set('X-Tenant', 'evil')
        .send({ email: OPERATOR.email(), password: OPERATOR.password() });
      expect(res.status).toBe(200);
      expect(claimsOf(res.body.token).tenant).toBe('acme');
    });

    it('вторую организацию создать нельзя', async () => {
      const { token } = await login(t, OPERATOR.email(), OPERATOR.password());
      const res = await request(t.url)
        .post('/api/v1/organizations')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Other', domain: 'other.local' });
      expect(res.status).toBe(404);
    });
  });

  it('2.2 организация из запроса игнорируется: пользователь и подразделение — в организации установки', async () => {
    const { token } = await login(t, OPERATOR.email(), OPERATOR.password());
    const ds = t.app.get(DataSource);
    const [{ id: orgId }] = await ds.query(
      'SELECT id FROM organizations ORDER BY id LIMIT 1',
    );
    const u = await request(t.url)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${token}`)
      .send({
        email: `${unique('org')}@acme.local`,
        firstName: 'A',
        lastName: 'B',
        organization: { id: 999 },
      });
    expect(u.status).toBe(201);
    const [row] = await ds.query(
      'SELECT "organizationId" FROM "user" WHERE id = $1',
      [u.body.id],
    );
    expect(row.organizationId).toBe(orgId);
    const d = await request(t.url)
      .post('/api/v1/departments')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: unique('dep'), organization: { id: 999 } });
    expect(d.status).toBe(201);
    const [dep] = await ds.query(
      'SELECT "organizationId" FROM departments WHERE id = $1',
      [d.body.id],
    );
    expect(dep.organizationId).toBe(orgId);
  });

  describe('2.3 несколько ролей', () => {
    it('пользователь с двумя ролями проходит маршруты обеих, с одной — только своей', async () => {
      const a = await createRole(t, ['admin:users:read']);
      const b = await createRole(t, ['admin:organization:read']);
      const both = await createUser(t, { roles: [a, b] });
      const onlyA = await createUser(t, { roles: [a] });
      const tb = (await login(t, both.email, both.password)).token;
      const ta = (await login(t, onlyA.email, onlyA.password)).token;
      const get = (path: string, token: string) =>
        request(t.url)
          .get(path)
          .query({ page: 1, limit: 1 })
          .set('Authorization', `Bearer ${token}`);
      expect((await get('/api/v1/users', tb)).status).toBe(200);
      expect((await get('/api/v1/organizations', tb)).status).toBe(200);
      expect((await get('/api/v1/users', ta)).status).toBe(200);
      expect((await get('/api/v1/organizations', ta)).status).toBe(403);
      expect(claimsOf(tb).roles).toEqual([a.name, b.name].sort());
    });

    it('права authz пользователя — объединение прав его ролей', async () => {
      const authz = t.app.get(AuthzService);
      const a = await createRole(t);
      const b = await createRole(t);
      await authz.setRolePermissions(a.id, ['agent:run:supplier-monitor']);
      await authz.setRolePermissions(b.id, [
        'connection:use:erp:stock.get',
        'agent:run:supplier-monitor',
      ]);
      const { user } = await createUser(t, { roles: [a, b] });
      expect(await authz.permissionsOfUser(user.id)).toEqual([
        'agent:run:supplier-monitor',
        'connection:use:erp:stock.get',
      ]);
      expect(await authz.userHas(user.id, 'agent:run:order-review')).toBe(
        false,
      );
    });

    it('роль снята — её права исчезают при следующем расчёте', async () => {
      const authz = t.app.get(AuthzService);
      const a = await createRole(t);
      const b = await createRole(t);
      await authz.setRolePermissions(a.id, ['agent:run:a']);
      await authz.setRolePermissions(b.id, ['agent:run:b']);
      const { user } = await createUser(t, { roles: [a, b] });
      await t.app.get(UsersService).update(user.id, { roles: [a] });
      expect(await authz.permissionsOfUser(user.id)).toEqual(['agent:run:a']);
    });

    it('неверное право роли отклоняется', async () => {
      const a = await createRole(t);
      await expect(
        t.app.get(AuthzService).setRolePermissions(a.id, ['bad permission']),
      ).rejects.toThrow();
    });
  });

  describe('2.5 технические учётки', () => {
    it('без учётки — 401, с учёткой — 200, пользовательский токен — 401', async () => {
      const { token } = await t.app
        .get(TechnicalAccountsService)
        .upsert(unique('acc'), ['internal:ping']);
      const none = await request(t.url).get('/internal/v1/whoami');
      expect(none.status).toBe(401);
      expect(none.body).toEqual({
        code: 'unauthorized',
        message: expect.any(String),
      });
      const ok = await request(t.url)
        .get('/internal/v1/whoami')
        .set('Authorization', `Bearer ${token}`);
      expect(ok.status).toBe(200);
      expect(ok.body.permissions).toEqual(['internal:ping']);
      const userToken = (await login(t, OPERATOR.email(), OPERATOR.password()))
        .token;
      const asUser = await request(t.url)
        .get('/internal/v1/whoami')
        .set('Authorization', `Bearer ${userToken}`);
      expect(asUser.status).toBe(401);
    });

    it('учётка без права маршрута — 403; отключённая — 401', async () => {
      const svc = t.app.get(TechnicalAccountsService);
      const name = unique('acc');
      const { token } = await svc.upsert(name, ['internal:ci']);
      const res = await request(t.url)
        .get('/internal/v1/whoami')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('forbidden');
      await svc.disable(name);
      const off = await request(t.url)
        .get('/internal/v1/whoami')
        .set('Authorization', `Bearer ${token}`);
      expect(off.status).toBe(401);
    });
  });

  describe('2.6 ключи подписи', () => {
    const fetchJwks = async () =>
      (await request(t.url).get('/.well-known/jwks.json')).body as {
        keys: { kid: string; d?: string; alg: string }[];
      };

    it('JWKS публикует ключи с kid и без закрытой части', async () => {
      const jwks = await fetchJwks();
      expect(jwks.keys.length).toBeGreaterThanOrEqual(2);
      for (const k of jwks.keys) {
        expect(k.kid).toEqual(expect.any(String));
        expect(k.alg).toBe('ES256');
        expect(k.d).toBeUndefined();
      }
    });

    it('подпись проверяется по ранее полученному открытому ключу без обращения к cortex', async () => {
      const { token } = await login(t, OPERATOR.email(), OPERATOR.password());
      const jwks = await fetchJwks();
      const kid = jwt.decode(token, { complete: true })!.header.kid;
      const jwk = jwks.keys.find((k) => k.kid === kid)!;
      // Дальше — только локальные данные.
      const key = createPublicKey({ key: jwk as any, format: 'jwk' });
      const c = jwt.verify(token, key, {
        algorithms: ['ES256'],
        audience: SESSION_TOKEN_AUDIENCE,
      }) as Record<string, unknown>;
      expect(c.sub).toMatch(/^user:\d+$/);
    });

    it('после смены ключа токен старого ключа проходит, новый подписан другим kid', async () => {
      const keys = t.app.get(KeysService);
      const before = (await login(t, OPERATOR.email(), OPERATOR.password()))
        .token;
      const oldKid = jwt.decode(before, { complete: true })!.header.kid;
      const newKid = await keys.rotate('session');
      expect(newKid).not.toBe(oldKid);
      const me = await request(t.url)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${before}`);
      expect(me.status).toBe(200);
      const after = (await login(t, OPERATOR.email(), OPERATOR.password()))
        .token;
      expect(jwt.decode(after, { complete: true })!.header.kid).toBe(newKid);
      const kids = (await fetchJwks()).keys.map((k) => k.kid);
      expect(kids).toEqual(expect.arrayContaining([oldKid, newKid]));
    });

    it('ключи двух видов токенов не взаимозаменяемы', async () => {
      const keys = t.app.get(KeysService);
      const now = Math.floor(Date.now() / 1000);
      // Токен, подписанный ключом полномочий, но с aud сессионного токена — не принимается как сессионный.
      const forged = await keys.sign('capability', {
        aud: SESSION_TOKEN_AUDIENCE,
        sub: 'user:1',
        sid: '1',
        iat: now,
        exp: now + 60,
      });
      await expect(keys.verify('session', forged)).rejects.toThrow();
      const me = await request(t.url)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${forged}`);
      expect(me.status).toBe(401);
      // Сессионный токен не проходит как токен полномочий.
      const { token } = await login(t, OPERATOR.email(), OPERATOR.password());
      await expect(keys.verify('capability', token)).rejects.toThrow();
      const cap = await keys.sign('capability', {
        aud: CAPABILITY_TOKEN_AUDIENCE,
        iat: now,
        exp: now + 60,
      });
      await expect(keys.verify('capability', cap)).resolves.toBeDefined();
    });

    it('истёкший сессионный токен недействителен', async () => {
      const keys = t.app.get(KeysService);
      const now = Math.floor(Date.now() / 1000);
      const expired = await keys.sign('session', {
        aud: SESSION_TOKEN_AUDIENCE,
        sub: 'user:1',
        sid: '1',
        iat: now - 120,
        exp: now - 60,
      });
      const me = await request(t.url)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${expired}`);
      expect(me.status).toBe(401);
    });
  });

  describe('2.7 версия политики', () => {
    it('снятие роли увеличивает счётчик, и он попадает в новый токен', async () => {
      const policy = t.app.get(PolicyVersionService);
      const a = await createRole(t);
      const b = await createRole(t);
      const u = await createUser(t, { roles: [a, b] });
      const pvBefore = claimsOf((await login(t, u.email, u.password)).token).pv;
      const v0 = await policy.current();
      await t.app.get(UsersService).update(u.user.id, { roles: [a] });
      const v1 = await policy.current();
      expect(v1).toBeGreaterThan(v0);
      const pvAfter = claimsOf((await login(t, u.email, u.password)).token).pv;
      expect(pvAfter).toBeGreaterThan(pvBefore);
    });

    it('изменение прав роли увеличивает счётчик', async () => {
      const policy = t.app.get(PolicyVersionService);
      const a = await createRole(t);
      const v0 = await policy.current();
      await t.app.get(AuthzService).setRolePermissions(a.id, ['agent:run:x']);
      expect(await policy.current()).toBeGreaterThan(v0);
    });
  });
});
