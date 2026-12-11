import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '@usersModule/entities/user.entity';
import { Organization } from '@organizationsModule/entities/organization.entity';
import { RoleEnum } from '@modules/role/roles.enum';
import { StatusEnum } from '@modules/statuses/statuses.enum';

/**
 * Platform operator — the only local account (design: "local login remains only
 * for the platform operator during initial setup"). Email and password are provided by the installation; without a password,
 * the operator is not created, and there are no default passwords.
 */
@Injectable()
export class UserSeedService {
  private readonly logger = new Logger('UserSeed');

  constructor(
    @InjectRepository(User)
    private readonly repository: Repository<User>,
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
  ) {}

  async run(): Promise<void> {
    const email = (
      process.env.CORTEX_OPERATOR_EMAIL ?? 'operator@megabrain.local'
    ).toLowerCase();
    const password = process.env.CORTEX_OPERATOR_PASSWORD;
    if (!password) {
      this.logger.warn(
        'CORTEX_OPERATOR_PASSWORD не задан — оператор платформы не создан',
      );
      return;
    }
    const exists = await this.repository.findOne({
      where: { email },
      withDeleted: true,
    });
    if (exists) return;
    const org = await this.orgRepo.findOne({ where: {}, order: { id: 'ASC' } });
    await this.repository.save(
      this.repository.create({
        firstName: 'Platform',
        lastName: 'Operator',
        email,
        password,
        ...(org ? { organization: { id: org.id } } : {}),
        roles: [{ id: RoleEnum.admin }],
        status: { id: StatusEnum.active },
      }),
    );
  }
}
