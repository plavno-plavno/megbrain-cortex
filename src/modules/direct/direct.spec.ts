import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { DirectMessages1798600000000 } from '../../database/migrations/1798600000000-DirectMessages';
import { DirectService } from './direct.service';
import { directCommand } from './direct.controller';

it('rejects forged authors, empty text and invalid peers', () => {
  const msg = {
    op: 'send',
    peer: 'user:2',
    clientId: randomUUID(),
    text: 'Hello',
  };
  expect(directCommand.parse(msg)).toMatchObject({ peer: 2 });
  for (const extra of [{ sender: 3 }, { text: ' ' }, { peer: 'user:0' }]) {
    expect(directCommand.safeParse({ ...msg, ...extra }).success).toBe(false);
  }
});

// Optional isolated PostgreSQL database. All objects live in a fresh private schema.
(process.env.DIRECT_TEST_URL ? describe : describe.skip)(
  'direct PostgreSQL',
  () => {
    const schema = 'dm_' + randomUUID().replace(/-/g, '');
    const ds = new DataSource({
      type: 'postgres',
      url: process.env.DIRECT_TEST_URL,
      extra: { options: '-c search_path=' + schema },
    });
    const service = new DirectService(
      ds,
      new ConfigService({ cortex: { tenant: 'pilot' } }),
    );
    const migration = new DirectMessages1798600000000();
    beforeAll(async () => {
      await ds.initialize();
      await ds.query('CREATE SCHEMA ' + schema);
      await ds.query(`CREATE TABLE "user"(id integer PRIMARY KEY, "organizationId" integer,"statusId" integer,"deletedAt" timestamptz,"firstName" text,"lastName" text,email text,"departmentId" integer);
   CREATE TABLE departments(id integer,name text,"archivedAt" timestamptz);
   CREATE TABLE user_avatar(user_id integer,google_picture text,custom_picture text);
   INSERT INTO "user"(id,"organizationId","statusId",email) VALUES (1,1,1,'a'),(2,1,1,'b'),(3,1,1,'c'),(4,2,1,'d'),(5,1,2,'e'),(6,null,1,'f');`);
      const runner = ds.createQueryRunner();
      try {
        await migration.up(runner);
      } finally {
        await runner.release();
      }
    });
    afterAll(async () => {
      const runner = ds.createQueryRunner();
      try {
        await migration.down(runner);
      } finally {
        await runner.release();
        await ds.query('DROP SCHEMA ' + schema + ' CASCADE');
        await ds.destroy();
      }
    });
    const send = (
      me: number,
      peer: number,
      text: string,
      clientId = randomUUID(),
    ) => service.execute(me, { op: 'send', peer, text, clientId });
    const list = (me: number, directory = true) =>
      service.execute(me, { op: 'list', directory });
    const history = (me: number, peer: number) =>
      service.execute(me, { op: 'history', peer });
    it('isolates users, organizations and assistant input', async () => {
      expect((await list(1)).peers.map((p: { id: string }) => p.id)).toEqual([
        'user:2',
        'user:3',
      ]);
      expect((await history(1, 2)).messages).toEqual([]);
      expect((await list(1, false)).peers).toEqual([]);
      for (const peer of [1, 4, 5, 6])
        await expect(send(1, peer, 'x')).rejects.toMatchObject({ status: 404 });
      await expect(list(6)).rejects.toMatchObject({ status: 403 });
    });
    it('serializes simultaneous first messages and retries and limits read state to the pair', async () => {
      const id = randomUUID();
      const [a, b, c] = await Promise.all([
        send(1, 2, '@atlas', id),
        send(2, 1, 'reply'),
        send(1, 2, '@atlas', id),
      ]);
      expect(a).toEqual(c);
      expect(a.seq).not.toBe(b.seq);
      await expect(send(1, 2, 'changed', id)).rejects.toMatchObject({
        status: 409,
      });
      expect(
        (await history(1, 2)).messages.map((m: { text: string }) => m.text),
      ).toEqual(
        (await history(2, 1)).messages.map((m: { text: string }) => m.text),
      );
      expect((await history(3, 1)).messages).toHaveLength(0);
      await expect(
        service.execute(3, { op: 'read', peer: 1, seq: 1 }),
      ).rejects.toMatchObject({ status: 404 });
      expect((await list(2, false)).peers).toMatchObject([
        { id: 'user:1', unread: 1, latest: a.seq, first: a.seq },
      ]);
      for (const seq of [2, 1])
        await service.execute(2, { op: 'read', peer: 1, seq });
      expect((await list(1, false)).peers[0].peerSeen).toBe(2);
      expect((await list(2, false)).peers[0].unread).toBe(0);
    });
    it('pages history without gaps and revokes access on deactivation', async () => {
      for (let i = 0; i < 63; i++) await send(2, 1, String(i));
      const page = await history(1, 2);
      const prev = await service.execute(1, {
        op: 'history',
        peer: 2,
        before: page.messages[0].seq,
      });
      expect([...prev.messages, ...page.messages].map((m) => m.seq)).toEqual(
        Array.from({ length: 65 }, (_, i) => i + 1),
      );
      await ds.query('UPDATE "user" SET "statusId"=2 WHERE id=2');
      await expect(history(2, 1)).rejects.toMatchObject({ status: 403 });
      await expect(send(1, 2, 'x')).rejects.toMatchObject({ status: 404 });
      expect((await list(1)).peers[0].name).toBeNull();
      expect((await history(1, 2)).messages).toHaveLength(60);
    });
  },
);
