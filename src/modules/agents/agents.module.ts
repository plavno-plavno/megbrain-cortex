import { BuilderAssistantService } from './builder/builder-assistant.service';
import { LlmModule } from '@modules/llm/llm.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '@modules/auth/auth.module';
import { AuthzModule } from '@modules/authz/authz.module';
import { ConnectionsModule } from '@modules/connections/connections.module';
import { ToolsModule } from '@modules/tools/tools.module';
import { ConfigService } from '@nestjs/config';
import { AllConfigType } from '@config/config.type';
import { PolicyModule } from '@modules/policy/policy.module';
import { Agent, AgentDraft, AgentVersion } from './agent.entity';
import { BuilderController } from './builder/builder.controller';
import { BuilderService } from './builder/builder.service';
import {
  BLOB_STORE,
  DisabledBlobStore,
  S3BlobStore,
} from './builder/blob-store';
import { AgentsService } from './agents.service';
import {
  AgentsAdminController,
  CiAgentsController,
  InternalAgentsController,
} from './agents.controller';
import { PlatformAgentsBootstrapService } from './platform/platform-agents-bootstrap.service';

@Module({
  imports: [
    LlmModule,
    TypeOrmModule.forFeature([Agent, AgentVersion, AgentDraft]),
    PolicyModule,
    AuthModule,
    AuthzModule,
    ToolsModule,
    ConnectionsModule,
  ],
  controllers: [
    CiAgentsController,
    InternalAgentsController,
    AgentsAdminController,
    BuilderController,
  ],
  providers: [
    AgentsService,
    BuilderService,
    BuilderAssistantService,
    PlatformAgentsBootstrapService,
    {
      // Agent text storage: S3 from CORTEX_S3_*; if unconfigured, publishing from the builder is disabled.
      provide: BLOB_STORE,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AllConfigType>) => {
        const s3 = config.getOrThrow('cortex', { infer: true }).s3;
        return s3 ? new S3BlobStore(s3) : new DisabledBlobStore();
      },
    },
  ],
  exports: [AgentsService, PlatformAgentsBootstrapService],
})
export class AgentsModule {}
