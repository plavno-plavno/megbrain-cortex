import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Consumer, Kafka, logLevel } from 'kafkajs';
import { AllConfigType } from '@config/config.type';
import { AGENT_EVENTS_TOPIC } from './event-schema';
import {
  ObservabilityIngestService,
  type IngestResult,
} from './observability.ingest.service';

export const OBSERVABILITY_CONSUMER_GROUP = 'cortex-observability';

/**
 * Bus consumer for `mb.agent.events` (group `cortex-observability`).
 * Starts non-blockingly when `kafkaBrokers` is set and autostart is enabled; in tests,
 * transactional ingestion is invoked directly via `ingestEvents`.
 */
@Injectable()
export class ObservabilityConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(ObservabilityConsumer.name);
  private consumer?: Consumer;
  private retryTimer?: NodeJS.Timeout;
  private stopped = false;
  private failures = 0;

  constructor(
    private readonly config: ConfigService<AllConfigType>,
    private readonly ingest: ObservabilityIngestService,
  ) {}

  onModuleInit(): void {
    const cortex = this.config.getOrThrow('cortex', { infer: true });
    if (
      cortex.kafkaBrokers.length === 0 ||
      !cortex.observabilityConsumerAutostart
    ) {
      return;
    }
    this.scheduleConnect(cortex.kafkaBrokers, 500);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    const c = this.consumer;
    this.consumer = undefined;
    if (c) {
      await c.disconnect().catch(() => undefined);
    }
  }

  async ingestEvents(events: unknown[]): Promise<IngestResult> {
    return this.ingest.ingestEvents(events);
  }

  private scheduleConnect(brokers: string[], delayMs: number): void {
    if (this.stopped) return;
    this.retryTimer = setTimeout(() => {
      void this.startConsumer(brokers).catch((e: unknown) => {
        this.failures += 1;
        if (this.failures === 1) {
          this.log.warn(
            `kafka consumer unavailable (${brokers.join(',')}): ${e instanceof Error ? e.message : String(e)}`,
          );
        }
        const c = this.consumer;
        this.consumer = undefined;
        void c?.disconnect().catch(() => undefined);
        const nextDelay = Math.min(
          30_000,
          1000 * 2 ** Math.min(this.failures, 5),
        );
        this.scheduleConnect(brokers, nextDelay);
      });
    }, delayMs);
    this.retryTimer.unref?.();
  }

  private async startConsumer(brokers: string[]): Promise<void> {
    if (this.stopped) return;
    const kafka = new Kafka({
      clientId: 'megabrain-cortex-observability',
      brokers,
      logLevel: logLevel.NOTHING,
      retry: { retries: 2 },
    });
    const consumer = kafka.consumer({ groupId: OBSERVABILITY_CONSUMER_GROUP });
    this.consumer = consumer;
    await consumer.connect();
    await consumer.subscribe({
      topic: AGENT_EVENTS_TOPIC,
      fromBeginning: false,
    });
    this.failures = 0;
    await consumer.run({
      eachBatchAutoResolve: true,
      eachBatch: async ({
        batch,
        resolveOffset,
        heartbeat,
        isRunning,
        isStale,
      }) => {
        const parsed: unknown[] = [];
        const offsets: string[] = [];
        for (const msg of batch.messages) {
          if (!isRunning() || isStale()) break;
          offsets.push(msg.offset);
          if (!msg.value) continue;
          try {
            parsed.push(JSON.parse(msg.value.toString('utf8')));
          } catch {
            this.log.warn('dropped non-JSON message on mb.agent.events');
          }
        }
        if (parsed.length > 0) {
          await this.ingest.ingestEvents(parsed);
        }
        for (const off of offsets) resolveOffset(off);
        await heartbeat();
      },
    });
    this.log.log(
      `subscribed ${OBSERVABILITY_CONSUMER_GROUP} to ${AGENT_EVENTS_TOPIC}`,
    );
  }
}
