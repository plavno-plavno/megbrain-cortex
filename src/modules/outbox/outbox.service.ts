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

export const DEFAULT_OUTBOX_RETENTION_DAYS = 7;
export const MIN_OUTBOX_RETENTION_DAYS = 1;
export const DEFAULT_OUTBOX_PRUNE_BATCH = 1000;
export const MAX_OUTBOX_PRUNE_BATCH = 10_000;

export interface OutboxPruneOptions {
  retentionDays?: number;
  batchSize?: number;
  now?: Date;
}

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Deletes a bounded batch of published `outbox_event` rows older than the retention window.
 * Unpublished rows (`"publishedAt" IS NULL`) are never touched.
 */
export async function prunePublishedOutbox(
  m: EntityManager,
  opts: OutboxPruneOptions = {},
): Promise<number> {
  const rawDays =
    opts.retentionDays ??
    parsePositiveIntEnv(
      'CORTEX_OUTBOX_RETENTION_DAYS',
      DEFAULT_OUTBOX_RETENTION_DAYS,
    );
  const retentionDays = Math.max(
    MIN_OUTBOX_RETENTION_DAYS,
    Math.floor(rawDays),
  );
  const rawBatch =
    opts.batchSize ??
    parsePositiveIntEnv(
      'CORTEX_OUTBOX_PRUNE_BATCH',
      DEFAULT_OUTBOX_PRUNE_BATCH,
    );
  const batchSize = Math.max(
    1,
    Math.min(MAX_OUTBOX_PRUNE_BATCH, Math.floor(rawBatch)),
  );
  const now = opts.now ?? new Date();
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);

  const deleted: unknown = await m.query(
    `DELETE FROM "outbox_event"
      WHERE ctid IN (
        SELECT ctid
        FROM "outbox_event"
        WHERE "publishedAt" IS NOT NULL
          AND "publishedAt" < $1
        ORDER BY "publishedAt" ASC
        LIMIT $2
      )
      RETURNING "id"`,
    [cutoff, batchSize],
  );
  return Array.isArray(deleted) ? deleted.length : 0;
}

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

  /** Removes a bounded batch of published outbox rows older than retentionDays (default 7). */
  async prunePublished(
    m: EntityManager,
    opts: OutboxPruneOptions = {},
  ): Promise<number> {
    return prunePublishedOutbox(m, opts);
  }
}
