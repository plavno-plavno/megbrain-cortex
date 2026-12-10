import { ConfigService } from '@nestjs/config';
import { CORTEX_EVENTS_TOPIC } from '@megabrain/contracts/cortex';
import { CortexOutboxEvent, OutboxService } from './outbox.service';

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
});
