import { WorkflowNotFoundError } from '@temporalio/client';
import { DataSource } from 'typeorm';
import { RecurringTasks1798200000000 } from '../../database/migrations/1798200000000-RecurringTasks';
import { RecurringService, taskView } from './recurring';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

const r = {
  id: 'task/acme/' + 'a'.repeat(32),
  tenant: 'acme',
  owner: 'user:42',
  agentId: 'harness',
  title: 'Частное поручение',
  context: 'none',
  trigger: { kind: 'event', fallbackMinutes: 15 },
  source: { name: 'orders', object: '48291' },
  action: 'transfer',
  mode: 'code',
  expiresAt: new Date(Date.now() + 3600000).toISOString(),
  revision: 3,
  checks: 1,
  calls: 0,
  tokens: 0,
  matches: 0,
  skipped: 0,
  maxCalls: 0,
  status: 'waiting_approval',
  approval: { hash: 'digest', value: 'TR-101', destination: 'sap' },
};
function setup(db: unknown) {
  const signal = jest.fn();
  const removeSchedule = jest.fn();
  const service = new RecurringService(
    db as never,
    { getOrThrow: () => ({ tenant: 'acme' }) } as never,
    {
      getClient: () =>
        Promise.resolve({
          workflow: { getHandle: () => ({ signal }) },
          schedule: { getHandle: () => ({ delete: removeSchedule }) },
        }),
    } as never,
    { record: jest.fn() } as never,
    {
      resolveScope: () =>
        Promise.resolve({ kind: 'departments', departmentIds: [3] }),
    } as never,
  );
  return { service, signal, removeSchedule };
}
it('скрывает данные от администратора и отмечает зависший запуск', () => {
  const row = {
    report: r as never,
    history: [],
    updated_at: new Date(Date.now() - 360000),
  };
  const text = JSON.stringify(taskView(row, true));
  for (const value of [
    r.title,
    r.source.object,
    r.approval.hash,
    r.approval.value,
  ])
    expect(text).not.toContain(value);
  expect(taskView(row, false)).toMatchObject({ approval: { value: 'TR-101' } });
  expect(
    taskView({ ...row, report: { ...r, status: 'running' } as never }, true)
      .stale,
  ).toBe(true);
});
it('только владелец из приложения подтверждает актуальное значение', async () => {
  const { service, signal } = setup({
    query: () => Promise.resolve([{ report: r }]),
    transaction: async (fn: (m: unknown) => Promise<void>) => fn({}),
  });
  const command = { id: r.id, command: 'approve', revision: 3 };
  await expect(service.control(command, 1, {} as never)).rejects.toThrow(
    ForbiddenException,
  );
  await expect(service.control(command, 42, undefined, true)).rejects.toThrow(
    ForbiddenException,
  );
  await expect(
    service.control({ ...command, revision: 2 }, 42),
  ).rejects.toThrow(ConflictException);
  await service.control(command, 42);
  expect(signal).toHaveBeenCalledTimes(1);
  expect(signal).toHaveBeenCalledWith('taskControl', 'approve', 3);
});
it('отклоняет чужую организацию и неизвестные поля до SQL', async () => {
  const { service } = setup({});
  await expect(service.record({ ...r, tenant: 'other' })).rejects.toThrow();
  await expect(service.record({ ...r, raw: 'private' })).rejects.toThrow();
});

// The isolated stand test creates only a transaction-local schema and always rolls it back.
(process.env.TASK_TEST_POSTGRES ? it : it.skip)(
  'PostgreSQL: монотонность, изоляция, история и событие',
  async () => {
    const db = await new DataSource({
      type: 'postgres',
      host: '127.0.0.1',
      port: Number(process.env.POSTGRES_PORT || 15432),
      username: 'temporal',
      password: process.env.POSTGRES_PASSWORD,
      database: 'megabrain',
      synchronize: false,
    }).initialize();
    const runner = db.createQueryRunner();
    try {
      await runner.startTransaction();
      const schema = 'test_tasks_' + Date.now();
      await runner.query('CREATE SCHEMA ' + schema);
      await runner.query('SET LOCAL search_path TO ' + schema);
      await new RecurringTasks1798200000000().up(runner);
      await runner.query('CREATE TABLE "user" (id int,"departmentId" int)');
      await runner.query(
        'CREATE TABLE "space" (id varchar,tenant varchar,status varchar)',
      );
      await runner.query(
        'CREATE TABLE space_member (space_id varchar,subject_type varchar,subject_id int,role varchar)',
      );
      await runner.query('INSERT INTO "user" VALUES (42,3),(43,4)');
      const { service, signal, removeSchedule } = setup(runner.manager);
      await service.record(r);
      await service.record({
        ...r,
        owner: 'user:43',
        id: r.id.replace(/a{32}/, 'b'.repeat(32)),
      });
      await service.record({ ...r, revision: 2, status: 'failed' });
      expect((await service.list(42))[0].status).toBe('waiting_approval');
      expect(await service.list(44)).toHaveLength(0);
      expect(await service.list(undefined, {} as never)).toHaveLength(1);
      await expect(
        service.control({ id: r.id, command: 'cancel', revision: 3 }, 43),
      ).rejects.toThrow(NotFoundException);
      for (let revision = 4; revision < 28; revision++)
        await service.record({
          ...r,
          revision,
          status: 'waiting',
          approval: undefined,
        });
      expect((await service.list(42))[0].history).toHaveLength(20);
      await service.event({ ...r.source, eventId: 'changed' });
      await service.event({
        ...r.source,
        object: 'other',
        eventId: 'irrelevant',
      });
      expect(signal).toHaveBeenCalledTimes(1);
      expect(signal).toHaveBeenCalledWith('taskEvent', 'changed');
      await runner.query("INSERT INTO space VALUES ('one','acme','active')");
      await runner.query(
        "INSERT INTO space_member VALUES ('one','user',43,'editor'),('one','user',44,'owner')",
      );
      const shared = {
        ...r,
        spaceId: 'one',
        threadId: 'two',
        routing: {
          ownership: 'space',
          destination: 'thread',
          notifications: 'attention_only',
        },
        revision: 28,
      };
      await service.record(shared);
      const list = (id: number) => service.list(id, undefined, 0, true);
      const teammate = (await list(43)).find((t) => t.id === r.id);
      expect(teammate).toMatchObject({ access: 'view', title: r.title });
      expect(teammate).not.toHaveProperty('source');
      expect(teammate).not.toHaveProperty('approval');
      expect(await list(42)).toHaveLength(0);
      expect(await list(44)).toHaveLength(1);
      await expect(
        service.control({ id: r.id, command: 'approve', revision: 28 }, 44),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.control({ id: r.id, command: 'cancel', revision: 28 }, 43),
      ).rejects.toThrow(ForbiddenException);
      await runner.query('DELETE FROM space_member WHERE subject_id=43');
      expect((await list(43)).map((t) => t.id)).not.toContain(r.id);

      const remove = { id: r.id, command: 'delete', revision: 28 };
      await expect(service.control(remove, 42)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.control(remove, 44)).rejects.toThrow(
        NotFoundException,
      );
      await runner.query(
        "INSERT INTO space_member VALUES ('one','user',42,'editor')",
      );
      await expect(
        service.control({ ...remove, revision: 27 }, 42),
      ).rejects.toThrow(ConflictException);
      await expect(
        service.control(remove, 42, undefined, true),
      ).rejects.toThrow(ForbiddenException);
      await expect(service.control(remove, 42, {} as never)).rejects.toThrow(
        ForbiddenException,
      );
      signal.mockClear().mockRejectedValueOnce(new Error('offline'));
      await expect(service.control(remove, 42)).rejects.toThrow('offline');
      expect(await list(42)).toHaveLength(1);
      await service.control(remove, 42);
      expect(signal).toHaveBeenLastCalledWith('cancel', {
        reason: 'job_deleted',
      });
      await service.control(remove, 42);
      expect(signal).toHaveBeenCalledTimes(2);
      await service.record({ ...shared, revision: 29, status: 'waiting' });
      expect(await list(42)).toHaveLength(0);
      expect(await list(44)).toHaveLength(0);
      expect(await service.list(42)).toHaveLength(0);
      expect(await service.list(undefined, {} as never)).toHaveLength(0);
      expect(await service.event({ ...r.source, eventId: 'after' })).toEqual({
        matched: 0,
      });
      expect(
        await runner.query(
          'SELECT report,history FROM recurring_task WHERE id=$1',
          [r.id],
        ),
      ).toEqual([{ report: { status: 'deleted' }, history: [] }]);
      const second = r.id.replace(/a{32}/, 'b'.repeat(32));
      await service.record({
        ...r,
        id: second,
        owner: 'user:43',
        revision: 4,
        status: 'completed',
        trigger: { kind: 'cron', expression: '0 12 * * *' },
      });
      await service.control({ ...remove, id: second, revision: 4 }, 43);
      expect(removeSchedule).toHaveBeenCalledTimes(1);
      expect(signal).toHaveBeenCalledTimes(2);
      expect(await list(43)).toHaveLength(0);
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
      await db.destroy();
    }
  },
  20000,
);

it('завершённый workflow не блокирует другие подписки, временная ошибка допускает повтор', async () => {
  const { service, signal } = setup({
    query: () => Promise.resolve([{ id: 'closed' }, { id: 'open' }]),
  });
  signal.mockRejectedValueOnce(
    new WorkflowNotFoundError('gone', 'closed', undefined),
  );
  const event = { ...r.source, eventId: 'next' };
  expect(await service.event(event)).toEqual({ matched: 1 });
  expect(signal).toHaveBeenCalledTimes(2);
  signal.mockRejectedValueOnce(new Error('unavailable'));
  await expect(service.event(event)).rejects.toThrow('unavailable');
});

it('passes the new interval only for a valid creator edit', async () => {
  const row = {
    ...r,
    status: 'paused',
    trigger: { kind: 'interval', everyMinutes: 10 },
  };
  const { service, signal } = setup({
    query: () => Promise.resolve([{ report: row }]),
    transaction: async (fn: (m: unknown) => Promise<void>) => fn({}),
  });
  const edit = {
    id: r.id,
    command: 'reschedule',
    revision: 3,
    everyMinutes: 15,
  };
  await expect(
    service.control({ ...edit, everyMinutes: 4 }, 42),
  ).rejects.toThrow();
  await expect(
    service.control({ ...edit, everyMinutes: 61 }, 42),
  ).rejects.toThrow();
  await expect(service.control(edit, 43)).rejects.toThrow();
  await expect(
    service.control({ ...edit, revision: undefined }, 42, undefined, true),
  ).rejects.toThrow();
  await expect(service.control(edit, 42, {} as never)).rejects.toThrow();
  await service.control(edit, 42, undefined, true);
  expect(signal).toHaveBeenCalledTimes(1);
  expect(signal).toHaveBeenCalledWith('taskControl', 'reschedule', 3, 15);
});

it('stores only bounded stage metadata in the run history', async () => {
  const query = jest.fn();
  const { service } = setup({ query });
  const steps = [
    { kind: 'read', name: 'orders', status: 'completed', durationMs: 42 },
    {
      kind: 'analyze',
      name: 'analyst',
      version: 1,
      status: 'failed',
      tokens: 55,
    },
  ];
  const report = { ...r, action: 'analyze', steps, approval: undefined };
  await service.record(report);
  expect(JSON.parse(query.mock.calls[0][1][5]).steps).toEqual(steps);
  for (const invalid of [
    [{ ...steps[1], draft: 'private' }],
    Array(5).fill(steps[0]),
  ]) {
    await expect(
      service.record({ ...report, steps: invalid }),
    ).rejects.toThrow();
  }
  expect(query).toHaveBeenCalledTimes(1);
});
