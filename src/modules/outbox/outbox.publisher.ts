import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Kafka, logLevel, Producer } from 'kafkajs';
import { DataSource } from 'typeorm';
import { OutboxEvent } from './outbox-event.entity';
import { OutboxPruneOptions, prunePublishedOutbox } from './outbox.service';

const OUTBOX_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

/** Sends messages to the bus; mocked in tests. */
export interface EventSink {
  send(
    messages: { topic: string; key: string; value: string }[],
  ): Promise<void>;
  close(): Promise<void>;
}

export const EVENT_SINK = 'EVENT_SINK';

export class KafkaSink implements EventSink {
  private producer: Producer;
  private connected = false;
  constructor(brokers: string[]) {
    this.producer = new Kafka({
      clientId: 'megabrain-cortex',
      brokers,
      logLevel: logLevel.NOTHING,
      retry: { retries: 0 },
    }).producer({ allowAutoTopicCreation: false, idempotent: false });
  }
  async send(
    messages: { topic: string; key: string; value: string }[],
  ): Promise<void> {
    if (!this.connected) {
      await this.producer.connect();
      this.connected = true;
    }
    const byTopic = new Map<string, { key: string; value: string }[]>();
    for (const m of messages) {
      byTopic.set(m.topic, [
        ...(byTopic.get(m.topic) ?? []),
        { key: m.key, value: m.value },
      ]);
    }
    try {
      await this.producer.sendBatch({
        acks: -1,
        topicMessages: [...byTopic].map(([topic, msgs]) => ({
          topic,
          messages: msgs,
        })),
      });
    } catch (e) {
      this.connected = false;
      await this.producer.disconnect().catch(() => undefined);
      throw e;
    }
  }
  async close(): Promise<void> {
    if (this.connected) await this.producer.disconnect();
  }
}

/**
 * Outbox publisher (task 9.1): sends batches in write order, retrying when the bus is unavailable.
 * At-least-once delivery: an event is marked published after broker acknowledgment;
 * retries reuse the same `id`, which runtime uses to deduplicate.
 */
@Injectable()
export class OutboxPublisher implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Outbox');
  private timer: NodeJS.Timeout | undefined;
  private pruneTimer: NodeJS.Timeout | undefined;
  private running = false;
  private pruning = false;
  private failures = 0;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly sink: EventSink | null,
  ) {}

  onModuleInit(): void {
    if (this.sink && process.env.CORTEX_OUTBOX_AUTOSTART !== 'false') {
      this.schedule(500);
    }
    if (
      process.env.NODE_ENV !== 'test' &&
      process.env.CORTEX_OUTBOX_AUTOSTART !== 'false' &&
      process.env.CORTEX_OUTBOX_PRUNE_ENABLED !== 'false'
    ) {
      this.schedulePrune(OUTBOX_PRUNE_INTERVAL_MS);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.pruneTimer) clearTimeout(this.pruneTimer);
    this.pruneTimer = undefined;
    await this.sink?.close().catch(() => undefined);
  }

  private schedulePrune(ms: number) {
    this.pruneTimer = setTimeout(() => {
      void this.prunePublished()
        .catch((e) =>
          this.log.warn(
            `outbox retention prune failed: ${(e as Error).message}`,
          ),
        )
        .finally(() => {
          if (this.pruneTimer) this.schedulePrune(OUTBOX_PRUNE_INTERVAL_MS);
        });
    }, ms);
    this.pruneTimer.unref?.();
  }

  /** Prune a bounded batch of published outbox rows older than retention window. */
  async prunePublished(opts: OutboxPruneOptions = {}): Promise<number> {
    if (this.pruning) return 0;
    this.pruning = true;
    try {
      return await prunePublishedOutbox(this.ds.manager, opts);
    } finally {
      this.pruning = false;
    }
  }

  private schedule(ms: number) {
    this.timer = setTimeout(() => {
      void this.flush()
        .catch(() => undefined)
        .finally(() => {
          if (this.timer)
            this.schedule(
              this.failures ? Math.min(30_000, 500 * 2 ** this.failures) : 500,
            );
        });
    }, ms);
    this.timer.unref?.();
  }

  /** Publish unpublished events; returns the count of published events. */
  async flush(limit = 100): Promise<number> {
    if (!this.sink || this.running) return 0;
    this.running = true;
    try {
      return await this.ds.transaction(async (m) => {
        const rows: OutboxEvent[] = await m
          .getRepository(OutboxEvent)
          .createQueryBuilder('e')
          .where('e.publishedAt IS NULL')
          .orderBy('e.createdAt', 'ASC')
          .addOrderBy('e.id', 'ASC')
          .limit(limit)
          .setLock('pessimistic_write')
          .setOnLocked('skip_locked')
          .getMany();
        if (rows.length === 0) return 0;
        try {
          await this.sink!.send(
            rows.map((r) => ({
              topic: r.topic,
              key: r.key,
              value: JSON.stringify(r.payload),
            })),
          );
        } catch (e) {
          this.failures++;
          await m.query(
            'UPDATE outbox_event SET attempts = attempts + 1, "lastError" = $2 WHERE id = ANY($1)',
            [rows.map((r) => r.id), String((e as Error).message).slice(0, 500)],
          );
          if (this.failures === 1)
            this.log.warn(`event bus unavailable: ${(e as Error).message}`);
          return 0;
        }
        this.failures = 0;
        await m.query(
          'UPDATE outbox_event SET "publishedAt" = now() WHERE id = ANY($1)',
          [rows.map((r) => r.id)],
        );
        return rows.length;
      });
    } finally {
      this.running = false;
    }
  }
}
