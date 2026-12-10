import request from 'supertest';
import { DataSource } from 'typeorm';
import { AuditRecord } from '../../src/modules/audit/audit-record.entity';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { createUser, login, startApp, TestApp, unique } from '../utils/app';

const bearer = { type: 'bearer' } as const;

describe('audit: расширенная фильтрация GET /v1/audit', () => {
  let t: TestApp;
  let officerToken: string;
  let employeeToken: string;
  const ds = () => t.app.get(DataSource);

  beforeAll(async () => {
    t = await startApp();
    const role = (name: string) =>
      ds().getRepository(RoleEntity).findOneByOrFail({ name });
    const off = await createUser(t, {
      roles: [await role('security-officer')],
    });
    const emp = await createUser(t, { roles: [await role('employee')] });
    officerToken = (await login(t, off.email, off.password)).token;
    employeeToken = (await login(t, emp.email, emp.password)).token;
  });

  afterAll(() => t.close());

  it('фильтрует записи аудита по actor, action, from, to, subjectType, subjectId и требует admin:audit:read', async () => {
    const actorA = `user:${Math.floor(Math.random() * 100000) + 1000}`;
    const actorB = `user:${Math.floor(Math.random() * 100000) + 1000}`;
    const subjMatch = unique('run-audit');

    await ds()
      .getRepository(AuditRecord)
      .save([
        {
          actor: actorA,
          action: 'run.cancelled',
          subjectType: 'run',
          subjectId: subjMatch,
          reason: 'in range',
          at: new Date('2026-12-05T12:00:00.000Z'),
          details: {},
        },
        {
          actor: actorA,
          action: 'run.cancelled',
          subjectType: 'run',
          subjectId: unique('run-old'),
          reason: 'too old',
          at: new Date('2026-11-20T12:00:00.000Z'),
          details: {},
        },
        {
          actor: actorB,
          action: 'device.revoke',
          subjectType: 'device',
          subjectId: unique('dev'),
          reason: 'other action',
          at: new Date('2026-12-06T12:00:00.000Z'),
          details: {},
        },
      ]);

    const res = await request(t.url)
      .get('/api/v1/audit')
      .query({
        actor: actorA,
        action: 'run.cancelled',
        subjectType: 'run',
        subjectId: subjMatch,
        from: '2026-12-01T00:00:00Z',
        to: '2026-12-10T23:59:59Z',
      })
      .auth(officerToken, bearer)
      .expect(200);

    expect(res.body.total).toBe(1);
    expect(res.body.data[0]).toMatchObject({
      actor: actorA,
      action: 'run.cancelled',
      subjectId: subjMatch,
      reason: 'in range',
    });

    await request(t.url)
      .get('/api/v1/audit?from=not-a-date')
      .auth(officerToken, bearer)
      .expect(400);

    await request(t.url)
      .get('/api/v1/audit')
      .auth(employeeToken, bearer)
      .expect(403);
  });
});
