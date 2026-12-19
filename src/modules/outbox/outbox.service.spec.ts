import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { CORTEX_EVENTS_TOPIC } from '@megabrain/contracts/cortex';
import { OutboxPublisher } from './outbox.publisher';
import {
  CortexOutboxEvent,
  DEFAULT_OUTBOX_PRUNE_BATCH,
  DEFAULT_OUTBOX_RETENTION_DAYS,
  OutboxService,
} from './outbox.service';

describe('OutboxService & CortexOutboxEvent space.* schemas', () => {
  const svc = new OutboxService({
    getOrThrow: () => ({ tenant: 'acme' }),
  } as unknown as ConfigService<never>);

  it('validates all collaborative space events in CortexOutboxEvent', () => {
    const base = {
      id: 'evt-1',
      time: '2026-12-10T10:00:00.000Z',
      tenant: 'acme',
      pv: 5,
      spaceId: 'spc_01abc',
    };
    expect(
      CortexOutboxEvent.safeParse({
        ...base,
        type: 'space.member_removed',
        userId: 'user:42',
      }).success,
    ).toBe(true);
    expect(
      CortexOutboxEvent.safeParse({
        ...base,
        type: 'space.member_role_changed',
        userId: 'user:42',
        role: 'editor',
      }).success,
    ).toBe(true);
    expect(
      CortexOutboxEvent.safeParse({
        ...base,
        type: 'space.roster_changed',
      }).success,
    ).toBe(true);
    expect(
      CortexOutboxEvent.safeParse({
        ...base,
        type: 'space.archived',
      }).success,
    ).toBe(true);
    expect(
      CortexOutboxEvent.safeParse({
        ...base,
        type: 'space.member_role_changed',
        userId: 'user:42',
        role: 'invalid',
      }).success,
    ).toBe(false);
  });

  it('enqueue writes serialized space.* event to outbox_event', async () => {
    const insert = jest.fn().mockResolvedValue(undefined);
    const out = await svc.enqueue({ insert } as never, {
      type: 'space.archived',
      pv: 12,
      spaceId: 'spc_xyz',
    });
    expect(out.tenant).toBe('acme');
    expect(out.type).toBe('space.archived');
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        topic: CORTEX_EVENTS_TOPIC,
        key: 'acme',
        payload: expect.objectContaining({
          type: 'space.archived',
          spaceId: 'spc_xyz',
          pv: 12,
        }),
      }),
    );
  });

  it('prunePublished deletes only published rows older than retention window with bounded batch', async () => {
    const now = new Date('2026-12-20T00:00:00.000Z');
    const query = jest.fn().mockResolvedValue([{ id: 'e1' }, { id: 'e2' }]);
    const deleted = await svc.prunePublished({ query } as never, {
      now,
      batchSize: 250,
    });

    expect(deleted).toBe(2);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as [string, [Date, number]];
    expect(sql).toContain('DELETE FROM "outbox_event"');
    expect(sql).toContain('"publishedAt" IS NOT NULL');
    expect(sql).toContain('"publishedAt" < $1');
    expect(sql).toContain('LIMIT $2');
    expect(params[0]).toEqual(
      new Date(now.getTime() - DEFAULT_OUTBOX_RETENTION_DAYS * 86_400_000),
    );
    expect(params[1]).toBe(250);
  });

  it('prunePublished enforces default batch size and clamps retention >= 1 day', async () => {
    const now = new Date('2026-12-20T00:00:00.000Z');
    const query = jest.fn().mockResolvedValue([]);
    await svc.prunePublished({ query } as never, {
      now,
      retentionDays: 0,
    });

    const [, params] = query.mock.calls[0] as [string, [Date, number]];
    expect(params[0]).toEqual(new Date(now.getTime() - 86_400_000));
    expect(params[1]).toBe(DEFAULT_OUTBOX_PRUNE_BATCH);
  });

  it('OutboxPublisher.prunePublished delegates with batch limit and disables timer in test env', async () => {
    const query = jest.fn().mockResolvedValue([{ id: 'e1' }]);
    const ds = { manager: { query } } as unknown as DataSource;
    const pub = new OutboxPublisher(ds, null);
    pub.onModuleInit();
    expect(await pub.prunePublished({ batchSize: 100 })).toBe(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('"publishedAt" IS NOT NULL'),
      [expect.any(Date), 100],
    );
    await pub.onModuleDestroy();
  });
});
