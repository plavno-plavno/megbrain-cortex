import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { FileSharingService, shareCommands } from './file-sharing.service';
import { FileSharing1798620000000 } from '../../database/migrations/1798620000000-FileSharing';

test('untrusted clients cannot select sender, tenant or approval result', () => {
  expect(
    shareCommands.safeParse({
      op: 'create',
      mode: 'link',
      path: 'docs/a',
      fileId: randomUUID(),
      sender: 1,
      tenant: 't',
      approved: true,
    }).success,
  ).toBe(false);
});

const url = process.env.MB_SHARE_TEST_DB;
(url ? describe : describe.skip)(
  'file sharing permissions and single use tickets',
  () => {
    const schema = 'share_' + randomUUID().replaceAll('-', '');
    const db = new DataSource({
      type: 'postgres',
      url,
      extra: { options: '-c search_path=' + schema },
    });
    const mail = jest.fn().mockResolvedValue(undefined);
    const manual = jest.fn().mockResolvedValue({ accepted: true });
    const svc = new FileSharingService(
      db,
      {
        getOrThrow: (k: string) =>
          ({
            'cortex.tenant': 't',
            'sso.publicUrl': 'https://example.org',
            'cortex.space': { url: 'http://127.0.0.1', token: 'test' },
          })[k],
      } as never,
      { sendMail: mail } as never,
      { manual } as never,
    );
    const fileId = randomUUID();
    const source = {
      spaceId: 's',
      path: 'artifacts/b/run/report.xlsx',
      fileId,
    };
    let sensitivity = 'internal';
    const execute = (user: number, input: object) =>
      svc.execute(user, input) as Promise<Record<string, any>>;
    const create = (user: number, props: object) =>
      execute(user, { ...source, op: 'create', ...props });
    const act = (user: number, id: string, action: string) =>
      execute(user, { op: 'action', action, id });
    const lastText = () =>
      mail.mock.calls[mail.mock.calls.length - 1]?.[0].text as string;
    beforeAll(async () => {
      await db.initialize();
      await db.query('CREATE SCHEMA ' + schema);
      await db.query(`CREATE TABLE tenant_policy(id int,context_policy jsonb);
   INSERT INTO tenant_policy VALUES(1,'{"allowExternalShare":true}');
   CREATE TABLE "user"(id int,"organizationId" int,"statusId" int,"deletedAt" timestamp,email text);
   INSERT INTO "user" SELECT n,CASE WHEN n=5 THEN 2 ELSE 1 END,1,null,'u'||n||'@example.org' FROM generate_series(1,6) n;
   CREATE TABLE space(id text,owner_id int,status text,tenant text,orphaned boolean);
   INSERT INTO space VALUES('s',1,'active','t',false);
   CREATE TABLE space_member(id serial,space_id text,subject_id int,role text,subject_type text default 'user');
   INSERT INTO space_member(space_id,subject_id,role) VALUES('s',1,'owner'),('s',2,'editor'),('s',3,'viewer');`);
      const runner = db.createQueryRunner();
      try {
        await new FileSharing1798620000000().up(runner);
      } finally {
        await runner.release();
      }
      jest.spyOn(global, 'fetch').mockImplementation(() =>
        Promise.resolve(
          Response.json({
            fileId,
            name: 'report.xlsx',
            size: 12,
            sensitivity,
            sha256: 'a'.repeat(64),
          }),
        ),
      );
    });
    afterAll(async () => {
      jest.restoreAllMocks();
      await db.query('DROP SCHEMA ' + schema + ' CASCADE');
      await db.destroy();
    });
    test('a non-member receives only the file, revoked grants invalidate outstanding tickets', async () => {
      const internal = { mode: 'internal', recipient: 4 };
      await expect(create(3, internal)).rejects.toThrow();
      await expect(create(1, { ...internal, recipient: 5 })).rejects.toThrow();
      const { id } = await create(2, internal);
      expect((await execute(4, { op: 'list' })).rows[0]).toMatchObject({
        id,
        incoming: true,
        unread: true,
      });
      await expect(act(6, id, 'download')).rejects.toThrow();
      const { ticket } = await act(4, id, 'download');
      expect(await svc.consume({ ticket })).toMatchObject({
        fileId,
        spaceId: 'shared:s',
      });
      await expect(svc.consume({ ticket })).rejects.toThrow();
      const pending = await act(4, id, 'download');
      await act(1, id, 'revoke');
      await expect(svc.consume({ ticket: pending.ticket })).rejects.toThrow();
    });
    test('confidential files require approval before the recipient can obtain a ticket', async () => {
      sensitivity = 'confidential';
      try {
        const { id } = await create(2, { mode: 'internal', recipient: 4 });
        await expect(act(4, id, 'download')).rejects.toThrow();
        await expect(act(1, id, 'download')).resolves.toHaveProperty('ticket');
        await act(1, id, 'approve');
        await expect(act(4, id, 'download')).resolves.toHaveProperty('ticket');
        await expect(
          create(1, { mode: 'email', email: 'test@example.org' }),
        ).rejects.toThrow();
      } finally {
        sensitivity = 'internal';
      }
    });
    test('owner review precedes email, failed OTP attempts persist, OTP is one use', async () => {
      const { id, state } = await create(2, {
        mode: 'email',
        email: 'partner@example.org',
      });
      expect(state).toBe('pending');
      expect(mail).not.toHaveBeenCalled();
      await expect(act(2, id, 'approve')).rejects.toThrow();
      await act(1, id, 'approve');
      const token = lastText().split('#')[1].split('\n')[0];
      await expect(svc.redeem({ token, op: 'download' })).rejects.toThrow();
      await svc.redeem({ token, op: 'request' });
      const code = lastText().match(/\d{8}/)?.[0];
      await expect(svc.redeem({ token, op: 'request' })).rejects.toThrow();
      await expect(
        svc.redeem({ token, op: 'download', code: '00000000' }),
      ).rejects.toThrow();
      expect(
        (await db.query('SELECT attempts FROM file_share WHERE id=$1', [id]))[0]
          .attempts,
      ).toBe(1);
      const result = await svc.redeem({ token, op: 'download', code });
      expect(result).toHaveProperty('ticket');
      await expect(
        svc.redeem({ token, op: 'download', code }),
      ).rejects.toThrow();
    });
    test('dedicated Mailgun transport handles invitations and codes without using system SMTP', async () => {
      const previous = process.env.MERIDIAN_SHARE_MAILER;
      process.env.MERIDIAN_SHARE_MAILER = 'mailgun';
      const count = mail.mock.calls.length;
      try {
        await create(1, { mode: 'email', email: 'guest@example.org' });
        const token = manual.mock.calls[0][0].text.split('#')[1].split('\n')[0];
        await svc.redeem({ token, op: 'request' });
        expect(manual).toHaveBeenCalledTimes(2);
        expect(manual.mock.calls[1][0]).toMatchObject({
          to: 'guest@example.org',
          text: expect.stringMatching(/\d{8}/),
        });
        expect(mail).toHaveBeenCalledTimes(count);
      } finally {
        if (previous === undefined) delete process.env.MERIDIAN_SHARE_MAILER;
        else process.env.MERIDIAN_SHARE_MAILER = previous;
      }
    });
    test('link requires public material and both policy switches; rotation and disable invalidate access', async () => {
      await expect(create(1, { mode: 'link' })).rejects.toThrow();
      await svc.configure({ links: true, maxDays: 30, domains: [] });
      await expect(create(1, { mode: 'link' })).rejects.toThrow();
      sensitivity = 'public';
      const { id, url } = await create(1, { mode: 'link' });
      const token = url.split('#')[1];
      expect(await svc.redeem({ token, op: 'download' })).toHaveProperty(
        'ticket',
      );
      const next = await act(1, id, 'rotate');
      await expect(svc.redeem({ op: 'download', token })).rejects.toThrow();
      await svc.configure({ links: false, maxDays: 30, domains: [] });
      await expect(
        svc.redeem({ op: 'download', token: next.url.split('#')[1] }),
      ).rejects.toThrow();
    });
  },
);
