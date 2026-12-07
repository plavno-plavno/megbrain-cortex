import { Module } from '@nestjs/common';
import { DepartmentService } from '@departmentsModule/department.service';
import { DepartmentsController } from '@departmentsModule/department.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IsExist } from '@utils/validators/is-exists.validator';
import { IsNotExist } from '@utils/validators/is-not-exists.validator';

import { Department } from '@departmentsModule/entities/department.entity';
import { NovaLogger } from '@logger/nova-logger.service';

@Module({
  imports: [TypeOrmModule.forFeature([Department])],
  controllers: [DepartmentsController],
  providers: [IsExist, IsNotExist, DepartmentService, NovaLogger],
  exports: [DepartmentService],
})
export class DepartmentsModule {}
