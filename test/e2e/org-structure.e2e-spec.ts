import request from 'supertest';
import { DataSource } from 'typeorm';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { AgentsService } from '../../src/modules/agents/agents.service';
import { DevicesService } from '../../src/modules/devices/devices.service';
import { userLimits } from '../../src/modules/authz/role-limits';
import { Agent } from '../../src/modules/agents/agent.entity';
import { StatusEnum } from '../../src/modules/statuses/statuses.enum';
import {
  claimsOf,
  createRole,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';

const bearer = { type: 'bearer' } as const;

/** org-structure: department tree, department roles, effective roles (active-directory-sync, tasks 1.1–1.5). */
describe('оргструктура и итоговые роли', () => {
  let t: TestApp;
  let ds: DataSource;
  let admin: string;
  let adminId: number;

  beforeAll(async () => {
    t = await startApp();
    ds = t.app.get(DataSource);
    const role = await ds
      .getRepository(RoleEntity)
      .findOneByOrFail({ name: 'client-admin' });
    const u = await createUser(t, { roles: [role] });
    adminId = u.user.id;
    admin = (await login(t, u.email, u.password)).token;
  });
  afterAll(() => t.close());

  const api = (
    method: 'get' | 'post' | 'patch' | 'put' | 'delete',
    path: string,
    token = admin,
  ) => request(t.url)[method](`/api/v1${path}`).auth(token, bearer);

  const dept = async (name: string, parentId: number | null = null) => {
    const r = await api('post', '/admin/departments').send({ name, parentId });
    expect(r.status).toBe(201);
    return r.body.id as number;
  };
  const putUserIn = (userId: number, departmentId: number | null) =>
    api('put', `/admin/users/${userId}/department`).send({ departmentId });
  const setDeptRoles = (id: number, roleIds: number[], token = admin) =>
    api('put', `/admin/departments/${id}/roles`, token).send({ roleIds });

  describe('Дерево департаментов', () => {
    it('Вложенный департамент', async () => {
      const msk = await dept(unique('Москва'));
      const sales = await dept('Продажи', msk);
      const tree = await api('get', '/admin/departments/tree');
      expect(tree.status).toBe(200);
      expect(tree.body.data).toContainEqual(
        expect.objectContaining({ id: sales, name: 'Продажи', parentId: msk }),
      );
      const card = await api('get', `/admin/departments/${sales}`);
      expect(card.body.path.map((p: { id: number }) => p.id)).toEqual([
        msk,
        sales,
      ]);
    });

    it('Одинаковые имена в разных ветках', async () => {
      const msk = await dept(unique('Москва'));
      const kzn = await dept(unique('Казань'));
      const a = await dept('Продажи', msk);
      const b = await dept('Продажи', kzn);
      expect(a).not.toBe(b);
      const dup = await api('post', '/admin/departments').send({
        name: 'Продажи',
        parentId: msk,
      });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('department_name_taken');
    });

    it('Цикл', async () => {
      const msk = await dept(unique('Москва'));
      const sales = await dept('Продажи', msk);
      const r = await api('patch', `/admin/departments/${msk}`).send({
        parentId: sales,
      });
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('department_cycle');
      const self = await api('patch', `/admin/departments/${msk}`).send({
        parentId: msk,
      });
      expect(self.body.code).toBe('department_cycle');
      const card = await api('get', `/admin/departments/${msk}`);
      expect(card.body.parentId).toBeNull();
    });

    it('перенос поддерева меняет пути вложенных', async () => {
      const msk = await dept(unique('Москва'));
      const kzn = await dept(unique('Казань'));
      const sales = await dept('Продажи', msk);
      const opt = await dept('Опт', sales);
      const r = await api('patch', `/admin/departments/${sales}`).send({
        parentId: kzn,
      });
      expect(r.status).toBe(200);
      const card = await api('get', `/admin/departments/${opt}`);
      expect(card.body.path.map((p: { id: number }) => p.id)).toEqual([
        kzn,
        sales,
        opt,
      ]);
    });

    it('Удаление непустого департамента', async () => {
      const msk = await dept(unique('Москва'));
      const sales = await dept('Продажи', msk);
      const withChild = await api('delete', `/admin/departments/${msk}`);
      expect(withChild.status).toBe(409);
      expect(withChild.body.code).toBe('department_not_empty');
      const u = await createUser(t);
      expect((await putUserIn(u.user.id, sales)).status).toBe(200);
      const withUser = await api('delete', `/admin/departments/${sales}`);
      expect(withUser.body.code).toBe('department_not_empty');
      await putUserIn(u.user.id, null);
      expect((await api('delete', `/admin/departments/${sales}`)).status).toBe(
        204,
      );
      expect((await api('delete', `/admin/departments/${msk}`)).status).toBe(
        204,
      );
    });

    it('департамент каталога: переименовать нельзя (department_managed_by_directory)', async () => {
      const [{ id }] = await ds.query(
        `INSERT INTO departments (name, source, "externalId") VALUES ($1, 'directory', $2) RETURNING id`,
        [unique('AD'), unique('guid')],
      );
      for (const r of [
        await api('patch', `/admin/departments/${id}`).send({ name: 'x' }),
        await api('delete', `/admin/departments/${id}`),
      ]) {
        expect(r.status).toBe(409);
        expect(r.body.code).toBe('department_managed_by_directory');
      }
    });

    it('прежние маршруты департаментов nova работают', async () => {
      const r = await api('post', '/departments').send({
        name: unique('nova'),
      });
      expect(r.status).toBe(201);
      expect((await api('get', `/departments/${r.body.id}`)).status).toBe(200);
    });

    it('без права — 403', async () => {
      const u = await createUser(t);
      const token = (await login(t, u.email, u.password)).token;
      expect((await api('get', '/admin/departments/tree', token)).status).toBe(
        403,
      );
    });
  });

  describe('Роли департамента и итоговые роли', () => {
    const authz = () => t.app.get(AuthzService);

    /** Role with both a grant and a console permission, to verify both permission calculations. */
    const grantedRole = async (grant: string, nova: string[] = []) => {
      const role = await createRole(t, nova);
      await authz().setRolePermissions(role.id, [grant]);
      return role;
    };

    it('Роль на департамент; Наследование вниз; Наследования вверх нет', async () => {
      const msk = await dept(unique('Москва'));
      const sales = await dept('Продажи', msk);
      const employee = await grantedRole('tool:run:web.fetch');
      const author = await grantedRole('tool:run:files.read', [
        'admin:agents:read',
      ]);
      expect((await setDeptRoles(msk, [employee.id])).status).toBe(200);
      expect((await setDeptRoles(sales, [author.id])).status).toBe(200);
      const inSales = await createUser(t);
      const inMsk = await createUser(t);
      await putUserIn(inSales.user.id, sales);
      await putUserIn(inMsk.user.id, msk);

      const salesPerms = await authz().permissionsOfUser(inSales.user.id);
      expect(salesPerms).toEqual(
        expect.arrayContaining(['tool:run:web.fetch', 'tool:run:files.read']),
      );
      const mskPerms = await authz().permissionsOfUser(inMsk.user.id);
      expect(mskPerms).toContain('tool:run:web.fetch');
      expect(mskPerms).not.toContain('tool:run:files.read');

      // Console permissions (nova `@Permission`) also follow effective roles.
      const token = (await login(t, inSales.email, inSales.password)).token;
      const access = await api('get', '/me/access', token);
      expect(access.body.roles).toEqual([employee.name, author.name].sort());
      expect(access.body.permissions).toContain('admin:agents:read');
      expect((await api('get', '/agents', token)).status).toBe(200);
      const mskToken = (await login(t, inMsk.email, inMsk.password)).token;
      expect((await api('get', '/agents', mskToken)).status).toBe(403);
    });

    it('Снятие роли с департамента; аудит назначения и снятия', async () => {
      const d = await dept(unique('Бухгалтерия'));
      const role = await grantedRole('tool:run:mail.send');
      const u = await createUser(t);
      await putUserIn(u.user.id, d);
      await setDeptRoles(d, [role.id]);
      expect(await authz().permissionsOfUser(u.user.id)).toContain(
        'tool:run:mail.send',
      );
      const card = await setDeptRoles(d, []);
      expect(card.body.roles).toEqual([]);
      expect(await authz().permissionsOfUser(u.user.id)).not.toContain(
        'tool:run:mail.send',
      );
      const audit: { details: { added: string[]; removed: string[] } }[] =
        await ds.query(
          `SELECT details FROM audit_record WHERE action = 'department.roles_changed' AND "subjectId" = $1 ORDER BY id`,
          [String(d)],
        );
      expect(audit.map((a) => a.details.added)).toEqual([[role.name], []]);
      expect(audit.map((a) => a.details.removed)).toEqual([[], [role.name]]);
      const events: unknown[] = await ds.query(
        `SELECT 1 FROM outbox_event WHERE payload->>'type' = 'user.roles_changed' AND payload->>'userId' = $1`,
        [`user:${u.user.id}`],
      );
      expect(events.length).toBeGreaterThanOrEqual(2);
    });

    it('Прямая роль и роль департамента: объединение прав, claim roles содержит обе', async () => {
      const d = await dept(unique('ИТ'));
      const direct = await grantedRole('tool:run:a.one');
      const fromDept = await grantedRole('tool:run:b.two');
      await setDeptRoles(d, [fromDept.id]);
      const u = await createUser(t, { roles: [direct] });
      await putUserIn(u.user.id, d);
      expect(await authz().permissionsOfUser(u.user.id)).toEqual(
        expect.arrayContaining(['tool:run:a.one', 'tool:run:b.two']),
      );
      const { token } = await login(t, u.email, u.password);
      expect(claimsOf(token).roles).toEqual(
        [direct.name, fromDept.name].sort(),
      );
    });

    it('Агент доступен роли департамента', async () => {
      const owner = await createUser(t);
      const agentId = unique('dept-agent');
      await ds.getRepository(Agent).save({
        id: agentId,
        title: 'Агент продаж',
        owner: owner.user,
        currentVersion: 1,
      });
      const role = await grantedRole(`agent:run:${agentId}`);
      const d = await dept(unique('Продажи'));
      await setDeptRoles(d, [role.id]);
      const inside = await createUser(t);
      const outside = await createUser(t);
      await putUserIn(inside.user.id, d);
      const agents = t.app.get(AgentsService);
      const ids = async (id: number) =>
        (await agents.availableTo(id)).agents.map((a) => a.id);
      expect(await ids(inside.user.id)).toContain(agentId);
      expect(await ids(outside.user.id)).not.toContain(agentId);
    });

    it('лимиты и политика устройства — по итоговым ролям', async () => {
      const role = await createRole(t);
      await ds.query(
        `UPDATE role SET "maxSteps" = 777, "allowWrite" = true WHERE id = $1`,
        [role.id],
      );
      const d = await dept(unique('Лимиты'));
      await setDeptRoles(d, [role.id]);
      const u = await createUser(t);
      await putUserIn(u.user.id, d);
      expect((await userLimits(ds.manager, u.user.id))?.maxSteps).toBe(777);
      expect(
        (await t.app.get(DevicesService).policyFor(u.user.id)).allowWrite,
      ).toBe(true);
    });

    it('Перенос в другой департамент', async () => {
      const sales = await dept(unique('Продажи'));
      const acc = await dept(unique('Бухгалтерия'));
      const rs = await grantedRole('tool:run:crm.read');
      const ra = await grantedRole('tool:run:ledger.read');
      await setDeptRoles(sales, [rs.id]);
      await setDeptRoles(acc, [ra.id]);
      const u = await createUser(t);
      await putUserIn(u.user.id, sales);
      expect(await authz().permissionsOfUser(u.user.id)).toContain(
        'tool:run:crm.read',
      );
      expect((await putUserIn(u.user.id, acc)).status).toBe(200);
      const perms = await authz().permissionsOfUser(u.user.id);
      expect(perms).toContain('tool:run:ledger.read');
      expect(perms).not.toContain('tool:run:crm.read');
    });

    it('Отключённый пользователь: роли департамента не возвращают доступ', async () => {
      const role = await ds
        .getRepository(RoleEntity)
        .findOneByOrFail({ name: 'client-admin' });
      const d = await dept(unique('Админы'));
      await setDeptRoles(d, [role.id]);
      const u = await createUser(t);
      await putUserIn(u.user.id, d);
      const { token } = await login(t, u.email, u.password);
      expect((await api('get', '/admin/users?limit=1', token)).status).toBe(
        200,
      );
      await ds.query('UPDATE "user" SET "statusId" = $2 WHERE id = $1', [
        u.user.id,
        StatusEnum.inactive,
      ]);
      expect((await api('get', '/admin/users?limit=1', token)).status).toBe(
        401,
      );
    });
  });

  describe('Защита от потери доступа', () => {
    it('Администратор снимает роль со своего департамента', async () => {
      const writer = await createRole(t, [
        'admin:roles:write',
        'admin:departments:read',
        'admin:departments:create',
        'admin:users:update',
      ]);
      const d = await dept(unique('Администраторы'));
      await setDeptRoles(d, [writer.id]);
      const u = await createUser(t);
      await putUserIn(u.user.id, d);
      const { token } = await login(t, u.email, u.password);
      const r = await setDeptRoles(d, [], token);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('self_lockout');
      const left: unknown[] = await ds.query(
        'SELECT 1 FROM department_role WHERE "departmentId" = $1',
        [d],
      );
      expect(left).toHaveLength(1);
      // Moving oneself out of a department also revokes the permission.
      const move = await putUserIn(u.user.id, null).auth(token, bearer);
      expect(move.status).toBe(409);
      expect(move.body.code).toBe('self_lockout');
    });
  });

  describe('Происхождение ролей', () => {
    it('Карточка пользователя; Та же роль из двух источников', async () => {
      const msk = await dept(unique('Москва'));
      const sales = await dept('Продажи', msk);
      const staff = await createRole(t);
      const both = await createRole(t);
      await setDeptRoles(msk, [staff.id, both.id]);
      const u = await createUser(t, { roles: [both] });
      await putUserIn(u.user.id, sales);
      const card = await api('get', `/admin/users/${u.user.id}`);
      expect(card.status).toBe(200);
      expect(card.body.departmentPath.map((p: { id: number }) => p.id)).toEqual(
        [msk, sales],
      );
      const mskName = card.body.departmentPath[0].name;
      const byName = (n: string) =>
        card.body.effectiveRoles.find((r: { name: string }) => r.name === n);
      expect(byName(staff.name).sources).toEqual([
        { source: 'department', departmentId: msk, department: mskName },
      ]);
      expect(
        byName(both.name).sources.map((s: { source: string }) => s.source),
      ).toEqual(['direct', 'department']);
      // Removing a direct role keeps it active via the department.
      await api('put', `/admin/users/${u.user.id}/roles`).send({ roleIds: [] });
      const after = await api('get', `/admin/users/${u.user.id}`);
      expect(after.body.roles).toEqual([]);
      expect(
        after.body.effectiveRoles.map((r: { name: string }) => r.name),
      ).toEqual(expect.arrayContaining([both.name, staff.name]));
    });

    it('список: департамент в строке, фильтр по департаменту с вложенными и по итоговой роли', async () => {
      const msk = await dept(unique('Москва'));
      const sales = await dept('Продажи', msk);
      const role = await createRole(t);
      await setDeptRoles(sales, [role.id]);
      const a = await createUser(t);
      const b = await createUser(t);
      const c = await createUser(t);
      await putUserIn(a.user.id, msk);
      await putUserIn(b.user.id, sales);
      const ids = async (qs: string) =>
        (await api('get', `/admin/users?limit=200&${qs}`)).body.data.map(
          (r: { id: number }) => r.id,
        );
      const nested = await ids(`department=${msk}`);
      expect(nested).toEqual(expect.arrayContaining([a.user.id, b.user.id]));
      expect(nested).not.toContain(c.user.id);
      expect(await ids(`department=${msk}&nested=false`)).toEqual([a.user.id]);
      expect(await ids(`role=${encodeURIComponent(role.name)}`)).toEqual([
        b.user.id,
      ]);
      const row = (
        await api('get', `/admin/users?limit=200&department=${sales}`)
      ).body.data[0];
      expect(row.department).toEqual({ id: sales, name: 'Продажи' });
    });
  });

  it('число сотрудников в дереве — с вложенными', async () => {
    const msk = await dept(unique('Москва'));
    const sales = await dept('Продажи', msk);
    for (const d of [msk, sales, sales]) {
      const u = await createUser(t);
      await putUserIn(u.user.id, d);
    }
    const tree = (await api('get', '/admin/departments/tree')).body.data;
    const node = (id: number) => tree.find((n: { id: number }) => n.id === id);
    expect(node(msk)).toMatchObject({ users: 1, usersTotal: 3 });
    expect(node(sales)).toMatchObject({ users: 2, usersTotal: 2 });
    expect(adminId).toBeGreaterThan(0);
  });
});
