import request from 'supertest';
import { DataSource } from 'typeorm';
import { CortexEvent } from '@megabrain/contracts/cortex';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { OutboxEvent } from '../../src/modules/outbox/outbox-event.entity';
import { AuditRecord } from '../../src/modules/audit/audit-record.entity';
import {
  claimsOf,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import { DESKTOP, tokenRequest } from '../utils/oauth';

const bearer = { type: 'bearer' } as const;

describe('группа 10: реестр устройств', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.close());

  const role = (name: string) =>
    t.app.get(DataSource).getRepository(RoleEntity).findOneByOrFail({ name });
  const employee = async () => {
    const u = await createUser(t, { roles: [await role('employee')] });
    return { ...u, token: (await login(t, u.email, u.password)).token };
  };
  const admin = async (name = 'client-admin') => {
    const u = await createUser(t, { roles: [await role(name)] });
    return { ...u, token: (await login(t, u.email, u.password)).token };
  };
  const register = (token: string, deviceId: string, name = 'Ноутбук') =>
    request(t.url)
      .post('/api/v1/me/devices')
      .auth(token, bearer)
      .send({ deviceId, name, platform: 'darwin' });
  const refresh = (refreshToken: string, deviceId?: string) =>
    tokenRequest(t, {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: DESKTOP.clientId,
      ...(deviceId ? { device_id: deviceId } : {}),
    });
  const events = async (deviceId: string) =>
    (
      await t.app
        .get(DataSource)
        .getRepository(OutboxEvent)
        .find({ order: { createdAt: 'ASC' } })
    )
      .map((e) => e.payload as unknown as CortexEvent)
      .filter((e) => e.type === 'device.revoked' && e.deviceId === deviceId);

  describe('10.1 регистрация при входе', () => {
    it('новое устройство: сессия устройства и политика', async () => {
      const u = await employee();
      const id = unique('dev');
      const res = await register(u.token, id);
      expect(res.status).toBe(200);
      expect(res.body.device).toEqual({ deviceId: id, status: 'active' });
      expect(res.body.session).toMatchObject({ token_type: 'Bearer' });
      expect(res.body.session.expires_in).toBeGreaterThan(3500);
      expect(res.body.policy).toEqual({
        allowRoots: true,
        allowWrite: false,
        uploadFileTypes: ['csv', 'docx', 'md', 'pdf', 'pptx', 'txt', 'xlsx'],
      });
      // 10.2: claim device_id and separate session.
      const c = claimsOf(res.body.session.access_token);
      expect(c.device_id).toBe(id);
      expect(c.sid).not.toBe(claimsOf(u.token).sid);
    });

    it('повторная регистрация тем же пользователем — то же устройство', async () => {
      const u = await employee();
      const id = unique('dev');
      await register(u.token, id, 'Старое имя');
      const again = await register(u.token, id, 'Новое имя');
      expect(again.status).toBe(200);
      const n = await t.app
        .get(DataSource)
        .query('SELECT name FROM device WHERE "deviceId" = $1', [id]);
      expect(n).toEqual([{ name: 'Новое имя' }]);
    });

    it('чужой deviceId — 409 без раскрытия владельца', async () => {
      const a = await employee();
      const b = await employee();
      const id = unique('dev');
      await register(a.token, id);
      const res = await register(b.token, id);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('device_conflict');
      expect(JSON.stringify(res.body)).not.toContain(a.email);
    });

    it('неполные данные — 400', async () => {
      const u = await employee();
      const res = await request(t.url)
        .post('/api/v1/me/devices')
        .auth(u.token, bearer)
        .send({ deviceId: 'x' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    });

    it('без входа — 401', async () => {
      expect(
        (await request(t.url).post('/api/v1/me/devices').send({})).status,
      ).toBe(401);
    });
  });

  describe('10.2/10.4 обновление токена устройства', () => {
    it('обновление с тем же устройством: device_id и политика', async () => {
      const u = await employee();
      const id = unique('dev');
      const reg = await register(u.token, id);
      const r = await refresh(reg.body.session.refresh_token, id);
      expect(r.status).toBe(200);
      expect(claimsOf(r.body.access_token).device_id).toBe(id);
      expect(r.body.policy).toEqual(reg.body.policy);
    });

    it('обновление с другим deviceId отклонено', async () => {
      const u = await employee();
      const reg = await register(u.token, unique('dev'));
      const r = await refresh(reg.body.session.refresh_token, unique('dev'));
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('device_mismatch');
    });

    it('политика меняется вслед за ролью', async () => {
      const u = await employee();
      const id = unique('dev');
      const reg = await register(u.token, id);
      const officer = await role('security-officer');
      await t.app
        .get(DataSource)
        .query('UPDATE user_role SET "roleId" = $1 WHERE "userId" = $2', [
          officer.id,
          u.user.id,
        ]);
      const r = await refresh(reg.body.session.refresh_token, id);
      expect(r.body.policy).toEqual({
        allowRoots: false,
        allowWrite: false,
        uploadFileTypes: [],
      });
    });
  });

  describe('10.5 списки устройств', () => {
    it('администратор видит устройства пользователя, сотрудник — только свои', async () => {
      const u = await employee();
      const d1 = unique('dev');
      const d2 = unique('dev');
      await register(u.token, d1);
      await register(u.token, d2);
      const a = await admin();
      const list = await request(t.url)
        .get(`/api/v1/devices?userId=user:${u.user.id}`)
        .auth(a.token, bearer);
      expect(list.status).toBe(200);
      expect(list.body.data.map((d: any) => d.deviceId).sort()).toEqual(
        [d1, d2].sort(),
      );
      expect(list.body.data[0]).toMatchObject({
        userId: `user:${u.user.id}`,
        platform: 'darwin',
        status: 'active',
      });

      const other = await employee();
      const denied = await request(t.url)
        .get(`/api/v1/devices?userId=user:${u.user.id}`)
        .auth(other.token, bearer);
      expect(denied.status).toBe(403);
      const mine = await request(t.url)
        .get('/api/v1/me/devices')
        .auth(u.token, bearer);
      expect(mine.body.data).toHaveLength(2);
      expect(
        (
          await request(t.url)
            .get('/api/v1/me/devices')
            .auth(other.token, bearer)
        ).body.data,
      ).toHaveLength(0);
    });
  });

  describe('10.6 отзыв и восстановление', () => {
    it('потерянный ноутбук: состояние, сессии, событие, аудит; второе устройство работает', async () => {
      const u = await employee();
      const lost = unique('dev');
      const other = unique('dev');
      const r1 = await register(u.token, lost);
      const r2 = await register(u.token, other);
      const officer = await admin('security-officer');
      const rev = await request(t.url)
        .post(`/api/v1/devices/${lost}/revoke`)
        .auth(officer.token, bearer)
        .send({ reason: 'потерян в такси' });
      expect(rev.status).toBe(200);
      expect(rev.body).toMatchObject({ deviceId: lost, status: 'revoked' });

      const bad = await refresh(r1.body.session.refresh_token, lost);
      expect(bad.status).toBe(401);
      const me = await request(t.url)
        .get('/api/v1/auth/me')
        .auth(r1.body.session.access_token, bearer);
      expect(me.status).toBe(401);
      expect((await refresh(r2.body.session.refresh_token, other)).status).toBe(
        200,
      );

      const ev = await events(lost);
      expect(ev).toHaveLength(1);
      expect(CortexEvent.parse(ev[0])).toMatchObject({
        type: 'device.revoked',
        tenant: 'acme',
        userId: `user:${u.user.id}`,
        deviceId: lost,
      });

      const audit = await t.app
        .get(DataSource)
        .getRepository(AuditRecord)
        .findOneByOrFail({ subjectId: lost, action: 'device.revoke' });
      expect(audit).toMatchObject({
        actor: `user:${officer.user.id}`,
        reason: 'потерян в такси',
        subjectType: 'device',
      });
      expect(audit.details).toEqual({ userId: `user:${u.user.id}` });
      const read = await request(t.url)
        .get(`/api/v1/audit?subjectType=device&subjectId=${lost}`)
        .auth(officer.token, bearer);
      expect(read.status).toBe(200);
      expect(read.body.data[0].reason).toBe('потерян в такси');

      const re = await register(u.token, lost);
      expect(re.status).toBe(403);
      expect(re.body.code).toBe('device_revoked');
    });

    it('без права отзыв отклоняется, состояние не меняется', async () => {
      const u = await employee();
      const id = unique('dev');
      await register(u.token, id);
      const res = await request(t.url)
        .post(`/api/v1/devices/${id}/revoke`)
        .auth(u.token, bearer)
        .send({});
      expect(res.status).toBe(403);
      const [row] = await t.app
        .get(DataSource)
        .query('SELECT status FROM device WHERE "deviceId" = $1', [id]);
      expect(row.status).toBe('active');
      expect(await events(id)).toHaveLength(0);
    });

    it('отзыв и немедленное восстановление: новый токен позже отзыва, старые сессии мертвы', async () => {
      const u = await employee();
      const id = unique('dev');
      const before = await register(u.token, id);
      const a = await admin();
      await request(t.url)
        .post(`/api/v1/devices/${id}/revoke`)
        .auth(a.token, bearer)
        .send({});
      const restored = await request(t.url)
        .post(`/api/v1/devices/${id}/restore`)
        .auth(a.token, bearer)
        .send({ reason: 'нашёлся' });
      expect(restored.status).toBe(200);
      expect(restored.body.status).toBe('active');

      const again = await register(u.token, id);
      expect(again.status).toBe(200);
      const [ev] = await events(id);
      const revokedAtSec = Math.floor(Date.parse((ev as any).revokedAt) / 1000);
      expect(claimsOf(again.body.session.access_token).iat).toBeGreaterThan(
        revokedAtSec,
      );
      expect(
        (await refresh(before.body.session.refresh_token, id)).status,
      ).toBe(401);
      const audit = await t.app
        .get(DataSource)
        .getRepository(AuditRecord)
        .countBy({ subjectId: id });
      expect(audit).toBe(2);
    });
  });
});
