import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '@modules/auth/auth.module';
import { AuthzModule } from '@modules/authz/authz.module';
import { ConnectionsModule } from '@modules/connections/connections.module';
import { ToolsModule } from '@modules/tools/tools.module';
import { Agent, AgentVersion } from './agent.entity';
import { AgentsService } from './agents.service';
import {
  AgentsAdminController,
  CiAgentsController,
  InternalAgentsController,
} from './agents.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([Agent, AgentVersion]),
    AuthModule,
    AuthzModule,
    ToolsModule,
    ConnectionsModule,
  ],
  controllers: [
    CiAgentsController,
    InternalAgentsController,
    AgentsAdminController,
  ],
  providers: [AgentsService],
  exports: [AgentsService],
})
export class AgentsModule {}
