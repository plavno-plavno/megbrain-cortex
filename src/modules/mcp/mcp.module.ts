import { Module } from '@nestjs/common';
import { AuditModule } from '@modules/audit/audit.module';
import { AuthModule } from '@modules/auth/auth.module';
import { KeysModule } from '@modules/keys/keys.module';
import { SessionModule } from '@modules/session/session.module';
import { SsoModule } from '@modules/sso/sso.module';
import { UsersModule } from '@modules/users/users.module';
import { McpAdminController } from './mcp-admin.controller';
import { McpController, McpMetadataController } from './mcp.controller';
import { McpService } from './mcp.service';

/** Cortex as an MCP server for administrators (change cortex-mcp-server). */
@Module({
  imports: [
    AuditModule,
    AuthModule,
    KeysModule,
    SessionModule,
    SsoModule,
    UsersModule,
  ],
  controllers: [McpController, McpMetadataController, McpAdminController],
  providers: [McpService],
})
export class McpModule {}
