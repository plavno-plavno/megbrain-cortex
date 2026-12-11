import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { z } from 'zod';
import { CORTEX_EVENTS_TOPIC, CortexEvent } from '@megabrain/contracts/cortex';
import { AllConfigType } from '@config/config.type';
import { OutboxEvent } from './outbox-event.entity';

export const CortexOutboxEvent = CortexEvent;
export type CortexOutboxEvent = z.infer<typeof CortexOutboxEvent>;

type Body<T> = T extends unknown ? Omit<T, 'id' | 'time' | 'tenant'> : never;
/** Event without the common fields populated by outbox: `id`, `time`, `tenant`. */
export type CortexEventBody = Body<CortexOutboxEvent>;

/** Writes `mb.cortex.events` events to the outbox inside the mutation transaction. */
@Injectable()
export class OutboxService {
  constructor(private readonly config: ConfigService<AllConfigType>) {}

  async enqueue(
    m: EntityManager,
    body: CortexEventBody,
  ): Promise<CortexOutboxEvent> {
    const tenant = this.config.getOrThrow('cortex', { infer: true }).tenant;
    // Contract schema is validated before writing: no event leaves for the bus that runtime cannot parse.
    const event = CortexOutboxEvent.parse({
      ...body,
      id: randomUUID(),
      time: new Date().toISOString(),
      tenant,
    });
    await m.insert(OutboxEvent, {
      id: event.id,
      topic: CORTEX_EVENTS_TOPIC,
      // Key is the tenant: events for the same tenant go to the same partition in order.
      key: tenant,
      payload: event as never,
      publishedAt: null,
    });
    return event;
  }
}
