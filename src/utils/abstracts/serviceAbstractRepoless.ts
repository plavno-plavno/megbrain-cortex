import { ObjectLiteral } from 'typeorm';
import { NovaLogger } from '@logger/nova-logger.service';

import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';

@Injectable()
export abstract class ServiceAbstractRepoless<T extends ObjectLiteral> {
  protected logger: NovaLogger;

  constructor(protected moduleRef: ModuleRef) {
    this.logger = this.moduleRef.get(NovaLogger, { strict: false });
  }

  findManyWithPagination(): any {}
}
