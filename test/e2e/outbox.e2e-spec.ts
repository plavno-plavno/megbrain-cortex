import { DataSource } from 'typeorm';
import { Kafka, logLevel } from 'kafkajs';
import { CORTEX_EVENTS_TOPIC, CortexEvent } from '@megabrain/contracts/cortex';
import { OutboxService } from '../../src/modules/outbox/outbox.service';
import {
  EventSink,
  KafkaSink,
  OutboxPublisher,
} from '../../src/modules/outbox/outbox.publisher';
import { OutboxEvent } from '../../src/modules/outbox/outbox-event.entity';
import { startApp, TestApp, unique } from '../utils/app';

/** Шина, которую тест «останавливает» и «запускает». */
class SwitchableSink implements EventSink {
  up = false;
  readonly sent: { topic: string; key: string; value: string }[] = [];
  send(m: { topic: string; key: string; value: string }[]) {
    if (!this.up) return Promise.reject(new Error('broker unavailable'));
    this.sent.push(...m);
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

describe('9.1 outbox и публикация в mb.cortex.events', () => {
  let t: TestApp;
  let ds: DataSource;
  beforeAll(async () => {
    t = await startApp();
    ds = t.app.get(DataSource);
    await ds.query(
      'UPDATE outbox_event SET "publishedAt" = now() WHERE "publishedAt" IS NULL',
    );
  });
  afterAll(() => t.close());

  const enqueue = (userId: string) =>
    ds.transaction((m) =>
      t.app
        .get(OutboxService)
        .enqueue(m, { type: 'user.roles_changed', pv: 7, userId }),
    );

  it('при остановленной шине операция успешна, событие приходит после её запуска', async () => {
    const sink = new SwitchableSink();
    const pub = new OutboxPublisher(ds, sink);
    const ev = await enqueue('user:42');
    expect(CortexEvent.parse(ev)).toMatchObject({
      tenant: 'acme',
      type: 'user.roles_changed',
    });

    expect(await pub.flush()).toBe(0);
    const row = await ds
      .getRepository(OutboxEvent)
      .findOneByOrFail({ id: ev.id });
    expect(row.publishedAt).toBeNull();
    expect(row.attempts).toBe(1);
    expect(row.lastError).toContain('broker unavailable');

    sink.up = true;
    expect(await pub.flush()).toBe(1);
    expect(sink.sent).toHaveLength(1);
    expect(sink.sent[0]).toMatchObject({
      topic: CORTEX_EVENTS_TOPIC,
      key: 'acme',
    });
    expect(JSON.parse(sink.sent[0].value)).toEqual(ev);
    expect(await pub.flush()).toBe(0);
  });

  it('дубль при повторной отправке имеет тот же идентификатор', async () => {
    const ev = await enqueue('user:43');
    let calls = 0;
    const flaky: EventSink = {
      // Брокер принял сообщение, но подтверждение потерялось: outbox отправит его ещё раз.
      send: (m) => {
        calls++;
        sent.push(...m);
        return calls === 1
          ? Promise.reject(new Error('ack lost'))
          : Promise.resolve();
      },
      close: () => Promise.resolve(),
    };
    const sent: { value: string }[] = [];
    const pub = new OutboxPublisher(ds, flaky);
    await pub.flush();
    await pub.flush();
    const ids = sent.map((s) => JSON.parse(s.value).id);
    expect(ids).toEqual([ev.id, ev.id]);
  });

  it('событие с нарушением схемы не записывается', async () => {
    await expect(
      ds.transaction((m) =>
        t.app.get(OutboxService).enqueue(m, {
          type: 'connection.closed',
          pv: 1,
          connectionId: 'erp',
        } as never),
      ),
    ).rejects.toThrow();
  });

  const brokers = (process.env.CORTEX_KAFKA_BROKERS || '127.0.0.1:19092').split(
    ',',
  );
  it('доставка в Redpanda стенда', async () => {
    const kafka = new Kafka({
      clientId: 'cortex-test',
      brokers,
      logLevel: logLevel.NOTHING,
    });
    const admin = kafka.admin();
    try {
      await admin.connect();
    } catch {
      console.warn(
        'Redpanda недоступна — проверка доставки в брокер пропущена',
      );
      return;
    }
    await admin.disconnect();
    const consumer = kafka.consumer({ groupId: unique('cortex-test') });
    await consumer.connect();
    await consumer.subscribe({
      topic: CORTEX_EVENTS_TOPIC,
      fromBeginning: false,
    });
    const got: CortexEvent[] = [];
    await consumer.run({
      eachMessage: ({ message }) => {
        got.push(JSON.parse(String(message.value)));
        return Promise.resolve();
      },
    });
    await new Promise((r) => setTimeout(r, 3000));

    const sink = new KafkaSink(brokers);
    const pub = new OutboxPublisher(ds, sink);
    const ev = await enqueue(`user:${Date.now() % 100000}`);
    expect(await pub.flush()).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < 50 && !got.some((g) => g.id === ev.id); i++)
      await new Promise((r) => setTimeout(r, 200));
    await consumer.disconnect();
    await sink.close();
    expect(got.find((g) => g.id === ev.id)).toEqual(ev);
  }, 30_000);
});
