import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '@modules/auth/auth.module';
import { MailboxModule } from '@modules/mailbox/mailbox.module';
import { Connection, ConnectionTool } from './connection.entity';
import { ConnectionsService } from './connections.service';
import { DatabaseWizardService } from './database-wizard.service';
import { McpWizardService } from './mcp-wizard.service';
import { McpCatalogEntry } from './catalog/mcp-catalog.entity';
import { McpCatalogService } from './catalog/mcp-catalog.service';
import {
  ConnectionsAdminController,
  InternalConnectionsController,
} from './connections.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([Connection, ConnectionTool, McpCatalogEntry]),
    AuthModule,
    MailboxModule,
  ],
  controllers: [ConnectionsAdminController, InternalConnectionsController],
  providers: [
    ConnectionsService,
    DatabaseWizardService,
    McpWizardService,
    McpCatalogService,
  ],
  exports: [ConnectionsService, DatabaseWizardService],
})
export class ConnectionsModule {}
