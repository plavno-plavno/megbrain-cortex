import { Module } from '@nestjs/common';
import { DepartmentsModule } from '@modules/departments/department.module';
import { ContextsAdminController } from './contexts-admin.controller';
import { ContextsAdminService } from './contexts-admin.service';
import { SpaceGovernanceClient } from './space-governance.client';

@Module({
  imports: [DepartmentsModule],
  controllers: [ContextsAdminController],
  providers: [SpaceGovernanceClient, ContextsAdminService],
  exports: [SpaceGovernanceClient, ContextsAdminService],
})
export class ContextsModule {}
