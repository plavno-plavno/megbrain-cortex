import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { User } from '@usersModule/entities/user.entity';
import crypto from 'crypto';
import { ServiceAbstract } from '@utils/abstracts/serviceAbstract';
import { DeepPartial, Repository } from 'typeorm';
import { ModuleRef } from '@nestjs/core';
import { installationOrganization } from '@modules/organizations/installation-organization';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { IPaginationOptions } from '@utils/types/pagination-options';
import { randomStringGenerator } from '@nestjs/common/utils/random-string-generator.util';
import { MailService } from '@modules/mail/mail.service';
import { ForgotService } from '@forgotModule/forgot.service';
import { FindOptionsWhere } from 'typeorm/find-options/FindOptionsWhere';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { Status } from '@modules/statuses/entities/status.entity';

@Injectable()
export class UsersService extends ServiceAbstract<User> {
  constructor(
    @InjectRepository(User)
    public repository: Repository<User>,
    private mailService: MailService,
    private forgotService: ForgotService,
    protected moduleRef: ModuleRef,
    private readonly policy: PolicyVersionService,
  ) {
    super(moduleRef);
    this.logger.setContext('UsersService');
  }

  /**
   * Изменение пользователя. Смена ролей или статуса меняет права, поэтому версия политики растёт
   * в той же транзакции (design, решение 5; задача 2.7).
   */
  async update(id: User['id'], payload: DeepPartial<User>): Promise<User> {
    const changesPolicy = 'roles' in payload || 'status' in payload;
    if (!changesPolicy) return super.update(id, payload);
    return this.repository.manager.transaction(async (m) => {
      const saved = await m.save(User, m.create(User, { id, ...payload }));
      await this.policy.bump(m);
      return saved;
    });
  }

  /** Пользователь всегда принадлежит организации установки (design, решение 1а). */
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
  ): Promise<[User[], number]> {
    return super.findManyWithPagination(paginationOptions, order, where);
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
