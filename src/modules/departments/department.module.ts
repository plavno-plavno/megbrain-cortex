import { Module } from '@nestjs/common';
import { DepartmentService } from '@departmentsModule/department.service';
import { DepartmentsController } from '@departmentsModule/department.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IsExist } from '@utils/validators/is-exists.validator';
import { IsNotExist } from '@utils/validators/is-not-exists.validator';

import { Department } from '@departmentsModule/entities/department.entity';
import { NovaLogger } from '@logger/nova-logger.service';
import { DepartmentsAdminController } from './departments-admin.controller';
import { DepartmentsAdminService } from './departments-admin.service';
import { InternalDepartmentsController } from './internal-departments.controller';
import { UserScopeService } from './user-scope.service';

@Module({
  imports: [TypeOrmModule.forFeature([Department])],
  controllers: [
    DepartmentsController,
    DepartmentsAdminController,
    InternalDepartmentsController,
  ],
  providers: [
    IsExist,
    IsNotExist,
    DepartmentService,
    DepartmentsAdminService,
    UserScopeService,
    NovaLogger,
  ],
  exports: [DepartmentService, DepartmentsAdminService, UserScopeService],
})
export class DepartmentsModule {}
