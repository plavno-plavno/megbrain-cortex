import {
  FileSharingController,
  InternalFileSharingController,
} from './file-sharing.controller';
import { FileSharingService } from './file-sharing.service';
import { MailerModule } from '@modules/mailer/mailer.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { KeysModule } from '@modules/keys/keys.module';
import { Agent } from '@modules/agents/agent.entity';
import { Connection } from '@modules/connections/connection.entity';
import { Space } from './entities/space.entity';
import { SpaceMember } from './entities/space-member.entity';
import { SpaceAgent } from './entities/space-agent.entity';
import { SpaceConnection } from './entities/space-connection.entity';
import { WorkspaceActions } from './workspace-actions.service';
import { SharedStorageService } from './shared-storage.service';
import { SpacesService } from './spaces.service';
import { SpacesController } from './spaces.controller';
import { AdminSpacesController } from './admin-spaces.controller';
import { InternalSpacesController } from './internal-spaces.controller';

@Module({
  imports: [
    KeysModule,
    MailerModule,
    TypeOrmModule.forFeature([
      Space,
      SpaceMember,
      SpaceAgent,
      SpaceConnection,
      Agent,
      Connection,
    ]),
  ],
  controllers: [
    FileSharingController,
    InternalFileSharingController,
    SpacesController,
    AdminSpacesController,
    InternalSpacesController,
  ],
  providers: [
    FileSharingService,
    SpacesService,
    WorkspaceActions,
    SharedStorageService,
  ],
  exports: [SpacesService],
})
export class SpacesModule {}
