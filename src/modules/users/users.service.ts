import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { User } from '@usersModule/entities/user.entity';
import crypto from 'crypto';
import { ServiceAbstract } from '@utils/abstracts/serviceAbstract';
import { DeepPartial, FindOptionsRelations, Repository } from 'typeorm';
import { ModuleRef } from '@nestjs/core';
import { installationOrganization } from '@modules/organizations/installation-organization';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { OutboxService } from '@modules/outbox/outbox.service';
import { userRef } from '@utils/ids/external-id';
import { IPaginationOptions } from '@utils/types/pagination-options';
import { randomStringGenerator } from '@nestjs/common/utils/random-string-generator.util';
import { MailService } from '@modules/mail/mail.service';
import { ForgotService } from '@forgotModule/forgot.service';
import { FindOptionsWhere } from 'typeorm/find-options/FindOptionsWhere';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { Status } from '@modules/statuses/entities/status.entity';
import {
  attachEffectiveRoles,
  effectiveRoleIds,
} from '@departmentsModule/effective-roles';

@Injectable()
export class UsersService extends ServiceAbstract<User> {
  constructor(
    @InjectRepository(User)
    public repository: Repository<User>,
    private mailService: MailService,
    private forgotService: ForgotService,
    protected moduleRef: ModuleRef,
    private readonly policy: PolicyVersionService,
    private readonly outbox: OutboxService,
  ) {
    super(moduleRef);
    this.logger.setContext('UsersService');
  }

  /**
   * Update user. Changing roles or status affects permissions, so the policy version increments
   * in the same transaction (design, decision 5; task 2.7).
   */
  async update(id: User['id'], payload: DeepPartial<User>): Promise<User> {
    const changesPolicy =
      'roles' in payload || 'status' in payload || 'department' in payload;
    if (!changesPolicy) return super.update(id, payload);
    return this.repository.manager.transaction(async (m) => {
      const before = await m.findOne(User, {
        where: { id },
        relations: { roles: true, status: true },
      });
      const rolesBefore = (await effectiveRoleIds(m, id)).join(',');
      const saved = await m.save(User, m.create(User, { id, ...payload }));
      const pv = await this.policy.bump(m);
      const after = await m.findOne(User, {
        where: { id },
        relations: { roles: true, status: true },
      });
      // Changes to effective roles (direct or via department) and status emit an event for runtime (task 9.5).
      if (rolesBefore !== (await effectiveRoleIds(m, id)).join(','))
        await this.outbox.enqueue(m, {
          type: 'user.roles_changed',
          pv,
          userId: userRef(id),
        });
      const was = before?.status?.id;
      const now = after?.status?.id;
      if (was !== now && now === StatusEnum.inactive)
        await this.outbox.enqueue(m, {
          type: 'user.disabled',
          pv,
          userId: userRef(id),
        });
      if (was !== now && now === StatusEnum.active && was !== undefined)
        await this.outbox.enqueue(m, {
          type: 'user.enabled',
          pv,
          userId: userRef(id),
        });
      return saved;
    });
  }

  /** Effective roles with permissions (`user.effectiveRoles`) for request authorization checks. */
  async attachEffectiveRoles(user: User): Promise<User> {
    const pv = await this.policy.current(this.repository.manager);
    return attachEffectiveRoles(this.repository.manager, user, pv);
  }

  /** User always belongs to the installation's organization (design, decision 1a). */
  async create(dto: DeepPartial<User>): Promise<User> {
    const organization = await installationOrganization(
      this.repository.manager,
    );
    return super.create({ ...dto, organization });
  }

  async findUserByEmail(email: string) {
    return await this.findOne({ email });
  }

  findManyWithPagination(
    paginationOptions: IPaginationOptions,
    order: object = { createdAt: 'DESC' },
    where?: FindOptionsWhere<User>[],
    relations?: FindOptionsRelations<User>,
  ): Promise<[User[], number]> {
    return super.findManyWithPagination(
      paginationOptions,
      order,
      where,
      relations,
    );
  }

  public async saveUser(user: User): Promise<User> {
    return await this.repository.save(user);
  }

  public async findUserWithRelations(
    id: number,
    relations?: Array<string>,
  ): Promise<User | null> {
    return await this.repository.findOne({
      where: { id },
      relations: relations || [],
    });
  }

  public async createSetPassword(user: User) {
    if (!user.email) {
      throw new UnprocessableEntityException();
    }
    const hash = crypto
      .createHash('sha256')
      .update(randomStringGenerator())
      .digest('hex');
    await this.forgotService.create({
      hash,
      user,
    });
    this.mailService
      .setPassword({
        to: user.email,
        data: {
          hash,
        },
      })
      .catch((error) =>
        this.logger.error(
          `Failed to send set-password email to ${user.email}: ${error.message}`,
        ),
      );
  }
}
