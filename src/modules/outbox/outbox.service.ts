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
/** Событие без общих полей, которые ставит outbox: `id`, `time`, `tenant`. */
export type CortexEventBody = Body<CortexOutboxEvent>;

/** Запись событий `mb.cortex.events` в outbox внутри транзакции изменения. */
@Injectable()
export class OutboxService {
  constructor(private readonly config: ConfigService<AllConfigType>) {}

  async enqueue(
    m: EntityManager,
    body: CortexEventBody,
  ): Promise<CortexOutboxEvent> {
    const tenant = this.config.getOrThrow('cortex', { infer: true }).tenant;
    // Схема контракта проверяется до записи: в шину не уходит событие, которое runtime не разберёт.
    const event = CortexOutboxEvent.parse({
      ...body,
      id: randomUUID(),
      time: new Date().toISOString(),
      tenant,
    });
    await m.insert(OutboxEvent, {
      id: event.id,
      topic: CORTEX_EVENTS_TOPIC,
      // Ключ — клиент: события одного клиента идут в одну партицию по порядку.
      key: tenant,
      payload: event as never,
      publishedAt: null,
    });
    return event;
  }
}
