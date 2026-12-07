import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { OutboxEvent } from './outbox-event.entity';
import { OutboxService } from './outbox.service';
import { EVENT_SINK, KafkaSink, OutboxPublisher } from './outbox.publisher';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([OutboxEvent])],
  providers: [
    OutboxService,
    {
      provide: EVENT_SINK,
      useFactory: () => {
        const brokers = (process.env.CORTEX_KAFKA_BROKERS ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        return brokers.length ? new KafkaSink(brokers) : null;
      },
    },
    {
      provide: OutboxPublisher,
      inject: [DataSource, EVENT_SINK],
      useFactory: (ds: DataSource, sink: KafkaSink | null) =>
        new OutboxPublisher(ds, sink),
    },
  ],
  exports: [OutboxService, OutboxPublisher],
})
export class OutboxModule {}
