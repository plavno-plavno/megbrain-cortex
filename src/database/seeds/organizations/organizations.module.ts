import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { OrganizationSeedService } from './organizations.service';
import { Organization } from '@organizationsModule/entities/organization.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Organization])],
  providers: [OrganizationSeedService],
  exports: [OrganizationSeedService],
})
export class OrganizationsSeedModule {}
