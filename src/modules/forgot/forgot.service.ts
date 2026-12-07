import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Forgot } from '@forgotModule/entities/forgot.entity';
import { ServiceAbstract } from '@utils/abstracts/serviceAbstract';
import { ModuleRef } from '@nestjs/core';

@Injectable()
export class ForgotService extends ServiceAbstract<Forgot> {
  constructor(
    @InjectRepository(Forgot)
    public readonly repository: Repository<Forgot>,
    protected moduleRef: ModuleRef,
  ) {
    super(moduleRef);
    this.logger.setContext('ForgotService');
  }
}
