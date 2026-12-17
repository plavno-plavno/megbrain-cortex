import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '@modules/auth/auth.module';
import { AuthzModule } from '@modules/authz/authz.module';
import { ConnectionsModule } from '@modules/connections/connections.module';
import { KeysModule } from '@modules/keys/keys.module';
import { QuotasModule } from '@modules/quotas/quotas.module';
import { ToolsModule } from '@modules/tools/tools.module';
import { RunGrant, RunPermissionSet, TenantPolicy } from './run.entity';
import { RunsService } from './runs.service';
import {
  InternalPolicyController,
  InternalRunsController,
  PolicyAdminController,
} from './runs.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([RunGrant, RunPermissionSet, TenantPolicy]),
    AuthModule,
    AuthzModule,
    ConnectionsModule,
    KeysModule,
    QuotasModule,
    ToolsModule,
  ],
  controllers: [
    InternalRunsController,
    InternalPolicyController,
    PolicyAdminController,
  ],
  providers: [RunsService],
  exports: [RunsService],
})
export class RunsModule {}
