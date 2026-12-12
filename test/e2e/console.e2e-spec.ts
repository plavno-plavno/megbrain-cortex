import request from 'supertest';
import { DataSource } from 'typeorm';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { createUser, login, startApp, TestApp } from '../utils/app';

const bearer = { type: 'bearer' } as const;

describe('группа 11: админ-API для консоли', () => {
  let t: TestApp;
  const tokens: Record<string, string> = {};
  beforeAll(async () => {
    t = await startApp();
    for (const name of ['client-admin', 'security-officer', 'employee']) {
      const role = await t.app
        .get(DataSource)
        .getRepository(RoleEntity)
        .findOneByOrFail({ name });
      const u = await createUser(t, { roles: [role] });
      tokens[name] = (await login(t, u.email, u.password)).token;
    }
  });
  afterAll(() => t.close());
  const get = (path: string, who: string) =>
    request(t.url).get(`/api/v1${path}`).auth(tokens[who], bearer);

  describe('11.3 права текущего пользователя', () => {
    it('офицер безопасности: отключение, отзыв, остановка, закрытие — без загрузки агентов', async () => {
      const r = await get('/me/access', 'security-officer');
      expect(r.status).toBe(200);
      expect(r.body.roles).toEqual(['security-officer']);
      for (const p of [
        'admin:users:disable',
        'admin:devices:revoke',
        'admin:agents:stop',
        'admin:connections:close',
      ])
        expect(r.body.permissions).toContain(p);
      expect(r.body.permissions).not.toContain('admin:agents:upload');
    });

    it('сотрудник: ни одного admin-права; вызов в обход интерфейса отклонён', async () => {
      expect((await get('/me/access', 'employee')).body.permissions).toEqual(
        [],
      );
      expect((await get('/admin/users', 'employee')).status).toBe(403);
      const officerUpload = await request(t.url)
        .post('/api/v1/agents/versions')
        .auth(tokens['security-officer'], bearer)
        .send({ spec: {} });
      expect(officerUpload.status).toBe(403);
    });
  });

  describe('11.4 списки: постраничная выдача, фильтры, сортировка', () => {
    const shape = {
      data: expect.any(Array),
      total: expect.any(Number),
      page: 1,
      limit: 2,
    };
    it.each([
      ['/admin/users?limit=2&sort=-createdAt'],
      ['/admin/roles?limit=2'],
      ['/admin/devices?limit=2'],
      ['/admin/agents?limit=2'],
      ['/admin/tools?limit=2'],
      ['/admin/connections?limit=2'],
    ])('%s', async (path) => {
      const r = await get(path, 'client-admin');
      expect(r.status).toBe(200);
      expect(r.body).toEqual(shape);
      expect(r.body.data.length).toBeLessThanOrEqual(2);
    });

    it('фильтр по роли и состоянию, поиск, неверная сортировка', async () => {
      const r = await get(
        '/admin/users?role=security-officer&status=active&limit=200',
        'client-admin',
      );
      expect(r.body.data.length).toBeGreaterThan(0);
      expect(
        r.body.data.every((u: { roles: { name: string }[] }) =>
          u.roles.some((x) => x.name === 'security-officer'),
        ),
      ).toBe(true);
      const roles = await get('/admin/roles?q=офицер', 'client-admin');
      expect(roles.body.data.map((x: { name: string }) => x.name)).toEqual([
        'security-officer',
      ]);
      expect(
        (await get('/admin/users?sort=password', 'client-admin')).status,
      ).toBe(400);
    });

    it('generic-page-agent: /admin/agents, /admin/tools и /admin/permission-catalog отдают платформенные признаки и скрывают платформенные права', async () => {
      const agents = await get('/admin/agents?limit=200', 'client-admin');
      expect(agents.status).toBe(200);
      const pb = agents.body.data.find(
        (a: { id: string }) => a.id === 'page-builder',
      );
      expect(pb).toMatchObject({
        id: 'page-builder',
        origin: 'platform',
        kind: 'system',
        source: 'platform',
        owner: 'platform',
      });

      const tools = await get('/admin/tools?limit=200', 'client-admin');
      expect(tools.status).toBe(200);
      expect(
        tools.body.data.find((x: { key: string }) => x.key === 'page.create@1'),
      ).toMatchObject({
        autoAttach: 'client-facing',
        systemOnly: false,
        managedByPlatform: true,
      });
      expect(
        tools.body.data.find((x: { key: string }) => x.key === 'page.build@1'),
      ).toMatchObject({
        queue: 'sandbox',
        autoAttach: 'none',
        systemOnly: true,
        managedByPlatform: true,
      });

      const permCat = await get('/admin/permission-catalog', 'client-admin');
      expect(permCat.status).toBe(200);
      const allValues = permCat.body.categories.flatMap(
        (c: { groups: { items: { value: string }[] }[] }) =>
          c.groups.flatMap((g) => g.items.map((i) => i.value)),
      );
      expect(allValues).not.toContain('agent:run:page-builder');
      expect(allValues).not.toContain('agent:publish:page-builder');
      expect(allValues).not.toContain('tool:use:page.create');
      expect(allValues).not.toContain('tool:use:page.write_files');
      expect(allValues).not.toContain('tool:use:doc.create');
      expect(allValues).not.toContain('tool:use:doc.read');
      expect(allValues).not.toContain('tool:use:doc.edit');

      for (const key of ['doc.create@1', 'doc.read@1', 'doc.edit@1']) {
        expect(
          tools.body.data.find((x: { key: string }) => x.key === key),
        ).toMatchObject({
          key,
          queue: 'docs',
          riskClass: 'read',
          autoAttach: 'client-facing',
          systemOnly: false,
          managedByPlatform: true,
        });
      }
    });
  });
});
