import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Department } from './entities/department.entity';
import { ServiceAbstract } from '@utils/abstracts/serviceAbstract';
import { ModuleRef } from '@nestjs/core';

@Injectable()
export class DepartmentService extends ServiceAbstract<Department> {
  constructor(
    @InjectRepository(Department)
    public repository: Repository<Department>,
    protected moduleRef: ModuleRef,
  ) {
    super(moduleRef);
    this.logger.setContext('DepartmentService');
  }
}
