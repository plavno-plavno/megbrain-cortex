import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Organization } from '@organizationsModule/entities/organization.entity';
import { Repository } from 'typeorm';

/** Single organization — the installation tenant (design: one client per installation). */
@Injectable()
export class OrganizationSeedService {
  constructor(
    @InjectRepository(Organization)
    private repository: Repository<Organization>,
  ) {}

  async run() {
    if (await this.repository.count()) return;
    const tenant = process.env.CORTEX_TENANT ?? 'acme';
    await this.repository.save(
      this.repository.create({
        name: process.env.CORTEX_ORGANIZATION_NAME ?? tenant,
        domain: process.env.CORTEX_ORGANIZATION_DOMAIN ?? `${tenant}.local`,
      }),
    );
  }
}
