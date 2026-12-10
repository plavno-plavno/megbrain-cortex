import request from 'supertest';
import { DataSource } from 'typeorm';
import { Department } from '../../src/modules/departments/entities/department.entity';
import { ObservabilityConsumer } from '../../src/modules/observability/observability.consumer';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { createUser, login, startApp, TestApp, unique } from '../utils/app';

const bearer = { type: 'bearer' } as const;

describe('unit-head-scope: изоляция поддерева Department.ancestors', () => {
  let t: TestApp;
  const ds = () => t.app.get(DataSource);
  const consumer = () => t.app.get(ObservabilityConsumer);

  let headToken: string;
  let orphanHeadToken: string;
  let adminToken: string;
  let officerToken: string;

  let depSubordinateId: number;
  let depSiblingId: number;
  let subordinateRunId: string;
  let siblingRunId: string;

  beforeAll(async () => {
    t = await startApp();
    const deptRepo = ds().getRepository(Department);
    const role = (name: string) =>
      ds().getRepository(RoleEntity).findOneByOrFail({ name });

    const depParent = await deptRepo.save({ name: unique('dept-D') });
    const depChild = await deptRepo.save({
      name: unique('dept-D-child'),
      parent: depParent,
    });
    const depOther = await deptRepo.save({ name: unique('dept-other') });

    const head = await createUser(t, { roles: [await role('unit-head')] });
    const orphanHead = await createUser(t, {
      roles: [await role('unit-head')],
    });
    const sub = await createUser(t, { roles: [await role('employee')] });
    const sib = await createUser(t, { roles: [await role('employee')] });
    const adm = await createUser(t, { roles: [await role('client-admin')] });
    const off = await createUser(t, {
      roles: [await role('security-officer')],
    });

    await ds().query(`UPDATE "user" SET "departmentId" = $1 WHERE "id" = $2`, [
      depParent.id,
      head.user.id,
    ]);
    await ds().query(`UPDATE "user" SET "departmentId" = $1 WHERE "id" = $2`, [
      depChild.id,
      sub.user.id,
    ]);
    await ds().query(`UPDATE "user" SET "departmentId" = $1 WHERE "id" = $2`, [
      depOther.id,
      sib.user.id,
    ]);

    depSubordinateId = sub.user.id;
    depSiblingId = sib.user.id;

    headToken = (await login(t, head.email, head.password)).token;
    orphanHeadToken = (await login(t, orphanHead.email, orphanHead.password))
      .token;
    adminToken = (await login(t, adm.email, adm.password)).token;
    officerToken = (await login(t, off.email, off.password)).token;

    subordinateRunId = unique('sub-run');
    siblingRunId = unique('sib-run');
    await consumer().ingestEvents([
      {
        schema: 1,
        id: `${subordinateRunId}@1#1`,
        type: 'run.started',
        time: '2026-12-10T10:00:00.000Z',
        tenant: 'acme',
        user: `user:${depSubordinateId}`,
        agent: { id: 'digest', version: 1 },
        runId: subordinateRunId,
      },
      {
        schema: 1,
        id: `${siblingRunId}@1#1`,
        type: 'run.started',
        time: '2026-12-10T10:00:00.000Z',
        tenant: 'acme',
        user: `user:${depSiblingId}`,
        agent: { id: 'digest', version: 1 },
        runId: siblingRunId,
      },
    ]);
  });

  afterAll(() => t.close());

  it('unit-head видит только подчинённых своего поддерева и получает 403 по соседнему департаменту', async () => {
    const listRes = await request(t.url)
      .get('/api/v1/admin/users?limit=200')
      .auth(headToken, bearer)
      .expect(200);
    const ids = listRes.body.data.map((u: { id: number }) => u.id);
    expect(ids).toContain(depSubordinateId);
    expect(ids).not.toContain(depSiblingId);

    // Своё поддерево — 200 по всем эндпоинтам.
    await request(t.url)
      .get(`/api/v1/admin/users/${depSubordinateId}`)
      .auth(headToken, bearer)
      .expect(200);
    for (const subPath of ['runs', 'usage', 'watches', 'space-summary']) {
      await request(t.url)
        .get(`/api/v1/admin/users/${depSubordinateId}/${subPath}`)
        .auth(headToken, bearer)
        .expect(200);
    }
    await request(t.url)
      .get(`/api/v1/admin/runs/${subordinateRunId}`)
      .auth(headToken, bearer)
      .expect(200);

    // Соседний департамент — 403 по всем эндпоинтам.
    await request(t.url)
      .get(`/api/v1/admin/users/${depSiblingId}`)
      .auth(headToken, bearer)
      .expect(403);
    for (const subPath of ['runs', 'usage', 'watches', 'space-summary']) {
      await request(t.url)
        .get(`/api/v1/admin/users/${depSiblingId}/${subPath}`)
        .auth(headToken, bearer)
        .expect(403);
    }
    await request(t.url)
      .get(`/api/v1/admin/runs/${siblingRunId}`)
      .auth(headToken, bearer)
      .expect(403);
  });

  it('unit-head без департамента получает пустой список пользователей и 403 при доступе к чужим', async () => {
    const emptyRes = await request(t.url)
      .get('/api/v1/admin/users')
      .auth(orphanHeadToken, bearer)
      .expect(200);
    expect(emptyRes.body.data).toEqual([]);
    expect(emptyRes.body.total).toBe(0);

    await request(t.url)
      .get(`/api/v1/admin/users/${depSubordinateId}`)
      .auth(orphanHeadToken, bearer)
      .expect(403);
    await request(t.url)
      .get(`/api/v1/admin/users/${depSubordinateId}/runs`)
      .auth(orphanHeadToken, bearer)
      .expect(403);
    await request(t.url)
      .get(`/api/v1/admin/runs/${subordinateRunId}`)
      .auth(orphanHeadToken, bearer)
      .expect(403);
  });

  it('client-admin и security-officer с глобальными правами видят оба департамента', async () => {
    for (const tok of [adminToken, officerToken]) {
      const listRes = await request(t.url)
        .get('/api/v1/admin/users?limit=200&sort=-createdAt')
        .auth(tok, bearer)
        .expect(200);
      const ids = listRes.body.data.map((u: { id: number }) => u.id);
      expect(ids).toEqual(
        expect.arrayContaining([depSubordinateId, depSiblingId]),
      );
      await request(t.url)
        .get(`/api/v1/admin/users/${depSiblingId}/runs`)
        .auth(tok, bearer)
        .expect(200);
    }
  });
});
