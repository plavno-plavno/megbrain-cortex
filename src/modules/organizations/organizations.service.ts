import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Organization } from '@organizationsModule/entities/organization.entity';
import { ServiceAbstract } from '@utils/abstracts/serviceAbstract';
import { ModuleRef } from '@nestjs/core';

@Injectable()
export class OrganizationsService extends ServiceAbstract<Organization> {
  constructor(
    @InjectRepository(Organization)
    public repository: Repository<Organization>,
    protected moduleRef: ModuleRef,
  ) {
    super(moduleRef);
    this.logger.setContext('OrganizationsService');
    this.defaultRelations = ['departments'];
  }

}
