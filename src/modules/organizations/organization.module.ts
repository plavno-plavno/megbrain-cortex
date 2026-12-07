import { Module } from '@nestjs/common';
import { OrganizationsService } from './organizations.service';
import { OrganizationController } from './organization.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IsExist } from '@utils/validators/is-exists.validator';
import { IsNotExist } from '@utils/validators/is-not-exists.validator';

import { Organization } from './entities/organization.entity';
import { NovaLogger } from '@logger/nova-logger.service';

@Module({
  imports: [TypeOrmModule.forFeature([Organization])],
  controllers: [OrganizationController],
  providers: [IsExist, IsNotExist, OrganizationsService, NovaLogger],
  exports: [OrganizationsService],
})
export class OrganizationsModule {}
