import { RoleAccessController } from './role-access.controller';
import { DatabasesController } from './databases.controller';
import { Module } from '@nestjs/common';
import { AuthModule } from '@modules/auth/auth.module';
import { AuthzModule } from '@modules/authz/authz.module';
import { AgentsModule } from '@modules/agents/agents.module';
import { ToolsModule } from '@modules/tools/tools.module';
import { ProvisioningModule } from '@modules/provisioning/provisioning.module';
import { UsersModule } from '@usersModule/users.module';
import { DepartmentsModule } from '@modules/departments/department.module';
import { ConsoleController, MyAccessController } from './console.controller';

@Module({
  imports: [
    AuthModule,
    AuthzModule,
    AgentsModule,
    ToolsModule,
    ProvisioningModule,
    UsersModule,
    DepartmentsModule,
  ],
  controllers: [
    MyAccessController,
    ConsoleController,
    DatabasesController,
    RoleAccessController,
  ],
})
export class ConsoleModule {}
