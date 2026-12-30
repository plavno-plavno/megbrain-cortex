import {
  RecurringService,
  InternalTasksController,
  MyTasksController,
  AdminTasksController,
} from './recurring';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DepartmentsModule } from '@modules/departments/department.module';
import { AgentRun } from './entities/agent-run.entity';
import { AgentRunEvent } from './entities/agent-run-event.entity';
import { AgentWatch } from './entities/agent-watch.entity';
import { UsageDaily } from './entities/usage-daily.entity';
import { ObservabilityIngestService } from './observability.ingest.service';
import { ObservabilityConsumer } from './observability.consumer';
import { ObservabilityService } from './observability.service';
import { ObservabilityController } from './observability.controller';

@Module({
  imports: [
    DepartmentsModule,
    TypeOrmModule.forFeature([AgentRun, AgentRunEvent, AgentWatch, UsageDaily]),
  ],
  controllers: [
    ObservabilityController,
    InternalTasksController,
    MyTasksController,
    AdminTasksController,
  ],
  providers: [
    RecurringService,
    ObservabilityIngestService,
    ObservabilityConsumer,
    ObservabilityService,
  ],
  exports: [
    ObservabilityIngestService,
    ObservabilityConsumer,
    ObservabilityService,
  ],
})
export class ObservabilityModule {}
