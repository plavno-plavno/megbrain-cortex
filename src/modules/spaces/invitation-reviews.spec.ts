import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { SpaceInvitationReviews1798610000000 } from '../../database/migrations/1798610000000-SpaceInvitationReviews';
import { SpacesService } from './spaces.service';
import { Space } from './entities/space.entity';
import { SpaceMember } from './entities/space-member.entity';

const url = process.env.MB_APPROVAL_TEST_DB;
(url ? describe : describe.skip)('Invitation review SQL', () => {
  const schema = 'review_' + randomUUID().replaceAll('-', '');
  const ds = new DataSource({
    type: 'postgres',
    url,
    extra: { options: '-c search_path=' + schema },
  });
  beforeAll(async () => {
    await ds.initialize();
    await ds.query('CREATE SCHEMA ' + schema);
    await ds.query(`CREATE TABLE space(id varchar(64) primary key,owner_id integer,title text,tenant text,status text);
      CREATE TABLE space_member(id serial primary key,space_id text,subject_type text,subject_id integer,role text);
      CREATE TABLE "user"(id integer primary key,email text,"statusId" integer,"deletedAt" timestamp);
      INSERT INTO "user" SELECT i,'user'||i||'@example.org',1,null FROM generate_series(1,5) AS i;
      INSERT INTO space VALUES ('s',1,'Team','tenant','active');
      INSERT INTO space_member(space_id,subject_type,subject_id,role) VALUES ('s','user',1,'owner'),('s','user',2,'editor'),('s','user',3,'owner'),('s','user',4,'viewer');`);
    const runner = ds.createQueryRunner();
    try {
      await new SpaceInvitationReviews1798610000000().up(runner);
    } finally {
      await runner.release();
    }
  });
  afterAll(async () => {
    await ds.query('DROP SCHEMA ' + schema + ' CASCADE');
    await ds.destroy();
  });
  const actor = (id: number) => ({ id }) as never;
  function make() {
    const db = {
      query: ds.query.bind(ds),
      transaction: (fn: (m: EntityManager) => Promise<unknown>) =>
        ds.transaction(async (m) => {
          const manager = {
            query: m.query.bind(m),
            getRepository: (entity: unknown) =>
              entity === Space
                ? { findOne: () => Promise.resolve({ ownerId: 1 }) }
                : entity === SpaceMember
                  ? {
                      findOneBy: async ({
                        subjectId,
                        role,
                      }: {
                        subjectId: number;
                        role?: string;
                      }) =>
                        (
                          await m.query(
                            'SELECT id,subject_id AS "subjectId" FROM space_member WHERE subject_id=$1 AND ($2::text IS NULL OR role=$2)',
                            [subjectId, role],
                          )
                        )[0],
                    }
                  : { findOne: () => Promise.resolve({ status: { id: 1 } }) },
          };
          return fn(manager as never);
        }),
    };
    const service = new SpacesService(
      db as never,
      {} as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
      { getOrThrow: () => ({ tenant: 'tenant' }) } as never,
      {} as never,
    );
    jest
      .spyOn(service, 'addMember')
      .mockImplementation(async (spaceId, owner, body, m) => {
        await m!.query(
          "INSERT INTO space_member(space_id,subject_type,subject_id,role) VALUES ($1,'user',$2,$3)",
          [spaceId, body.userId, body.role],
        );
        return {} as never;
      });
    return service;
  }
  it('isolates the designated owner, rejects duplicate decisions, and applies the reviewed role once', async () => {
    const svc = make();
    await expect(
      svc.proposeInvitation('s', actor(4), 5, 'viewer'),
    ).rejects.toThrow();
    await svc.proposeInvitation('s', actor(2), 5, 'viewer');
    const [row] = await svc.invitationReviews(actor(1));
    expect(row).toMatchObject({
      forMe: true,
      status: 'pending',
      role: 'viewer',
    });
    expect(await svc.invitationReviews(actor(3))).toEqual([]);
    expect((await svc.invitationReviews(actor(2)))[0].forMe).toBe(false);
    await expect(
      svc.reviewInvitation('s', actor(3), row.id, 'approve'),
    ).rejects.toThrow();
    await expect(
      svc.reviewInvitation('s', actor(2), row.id, 'approve'),
    ).rejects.toThrow();
    await svc.reviewInvitation('s', actor(2), row.id, 'withdraw');
    await expect(
      svc.reviewInvitation('s', actor(1), row.id, 'approve'),
    ).rejects.toThrow();
    await svc.proposeInvitation('s', actor(2), 5, 'editor');
    const [second] = await svc.invitationReviews(actor(1));
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        svc.reviewInvitation('s', actor(1), second.id, 'approve'),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(svc.addMember).toHaveBeenCalledTimes(1);
    expect(
      await ds.query('SELECT role FROM space_member WHERE subject_id=5'),
    ).toEqual([{ role: 'editor' }]);
  });
});
