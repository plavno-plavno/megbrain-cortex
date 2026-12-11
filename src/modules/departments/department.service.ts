import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DeepPartial, Repository } from 'typeorm';
import { installationOrganization } from '@modules/organizations/installation-organization';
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

  /** A department always belongs to the installation's organization; another cannot be chosen in the request. */
  async create(dto: DeepPartial<Department>): Promise<Department> {
    const organization = await installationOrganization(
      this.repository.manager,
    );
    return super.create({ ...dto, organization });
  }
}
