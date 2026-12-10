import request from 'supertest';
import { DataSource } from 'typeorm';
import { AuditRecord } from '../../src/modules/audit/audit-record.entity';
import { Department } from '../../src/modules/departments/entities/department.entity';
import { OutboxEvent } from '../../src/modules/outbox/outbox-event.entity';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { Space } from '../../src/modules/spaces/entities/space.entity';
import { SpaceMember } from '../../src/modules/spaces/entities/space-member.entity';
import { createUser, login, startApp, TestApp, unique } from '../utils/app';

const bearer = { type: 'bearer' } as const;

describe('spaces-offboarding: передача владения и orphaned при отключении пользователя', () => {
  let t: TestApp;
  const ds = () => t.app.get(DataSource);
  let officerToken: string;

  beforeAll(async () => {
    t = await startApp();
    const offRole = await ds()
      .getRepository(RoleEntity)
      .findOneByOrFail({ name: 'security-officer' });
    const off = await createUser(t, { roles: [offRole] });
    officerToken = (await login(t, off.email, off.password)).token;
  });

  afterAll(() => t.close());

  it('передаёт Space активному руководителю вышестоящего департамента, либо помечает orphaned без руководителя', async () => {
    const role = (name: string) =>
      ds().getRepository(RoleEntity).findOneByOrFail({ name });
    const deptRepo = ds().getRepository(Department);

    const parentDept = await deptRepo.save({ name: unique('root-dep') });
    const childDept = await deptRepo.save({
      name: unique('child-dep'),
      parent: parentDept,
    });

    const unitHead = await createUser(t, { roles: [await role('unit-head')] });
    await ds().query(`UPDATE "user" SET "departmentId" = $1 WHERE id = $2`, [
      parentDept.id,
      unitHead.user.id,
    ]);

    const ownerWithHead = await createUser(t, {
      roles: [await role('employee')],
    });
    await ds().query(`UPDATE "user" SET "departmentId" = $1 WHERE id = $2`, [
      childDept.id,
      ownerWithHead.user.id,
    ]);
    const ownerTok = (
      await login(t, ownerWithHead.email, ownerWithHead.password)
    ).token;

    const sp1 = await request(t.url)
      .post('/api/v1/spaces')
      .auth(ownerTok, bearer)
      .send({ title: 'Team Under Dept' })
      .expect(201);
    const spaceWithHeadId = sp1.body.id as string;

    // Отключение владельца -> передача руководителю unitHead.
    await request(t.url)
      .post(`/api/v1/users/${ownerWithHead.user.id}/disable`)
      .auth(officerToken, bearer)
      .send({ reason: 'offboarding' })
      .expect(200);

    const transferred = await ds()
      .getRepository(Space)
      .findOneByOrFail({ id: spaceWithHeadId });
    expect(transferred.ownerId).toBe(unitHead.user.id);
    expect(transferred.orphaned).toBe(false);

    const newOwnerMember = await ds()
      .getRepository(SpaceMember)
      .findOneByOrFail({
        spaceId: spaceWithHeadId,
        subjectType: 'user',
        subjectId: unitHead.user.id,
      });
    expect(newOwnerMember.role).toBe('owner');

    const auditTransfer = await ds().getRepository(AuditRecord).findOneBy({
      subjectId: spaceWithHeadId,
      action: 'space.owner_transferred',
    });
    expect(auditTransfer).not.toBeNull();

    const outbox = await ds().getRepository(OutboxEvent).find();
    expect(
      outbox.some(
        (o) =>
          (o.payload as { type: string; spaceId?: string; userId?: string })
            .type === 'space.member_role_changed' &&
          (o.payload as { spaceId?: string }).spaceId === spaceWithHeadId &&
          (o.payload as { userId?: string }).userId ===
            `user:${unitHead.user.id}`,
      ),
    ).toBe(true);

    // Владелец без департамента/руководителя -> Space помечается orphaned.
    const orphanOwner = await createUser(t, {
      roles: [await role('employee')],
    });
    const orphanTok = (await login(t, orphanOwner.email, orphanOwner.password))
      .token;
    const sp2 = await request(t.url)
      .post('/api/v1/spaces')
      .auth(orphanTok, bearer)
      .send({ title: 'Orphaned Team Space' })
      .expect(201);
    const orphanSpaceId = sp2.body.id as string;

    await request(t.url)
      .post(`/api/v1/users/${orphanOwner.user.id}/disable`)
      .auth(officerToken, bearer)
      .send({ reason: 'left company' })
      .expect(200);

    const orphanedSpace = await ds()
      .getRepository(Space)
      .findOneByOrFail({ id: orphanSpaceId });
    expect(orphanedSpace.orphaned).toBe(true);

    const auditOrphaned = await ds()
      .getRepository(AuditRecord)
      .findOneBy({ subjectId: orphanSpaceId, action: 'space.orphaned' });
    expect(auditOrphaned).not.toBeNull();
  });
});
