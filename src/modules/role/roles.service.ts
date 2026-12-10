import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { CreateRoleDto } from '@rolesModule/dto/create-role.dto';
import { UpdateRoleDto } from '@rolesModule/dto/update-role.dto';
import { RoleEntity } from '@rolesModule/entities/role.entity';
import { DeleteRecordResponseDto } from '@utils/dto/delete-record-response.dto';

import { ModuleRef } from '@nestjs/core';
import { ServiceAbstract } from '@utils/abstracts/serviceAbstract';
import { User } from '@usersModule/entities/user.entity';
import { AuditService } from '@modules/audit/audit.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { normalizeFileTypes } from '@modules/devices/device-policy';

function withFileTypes<T extends { uploadFileTypes?: string[] }>(dto: T): T {
  if (dto.uploadFileTypes === undefined) return dto;
  const t = normalizeFileTypes(dto.uploadFileTypes);
  if (!t) {
    throw new UnprocessableEntityException({
      errors: { uploadFileTypes: 'invalidFileType' },
    });
  }
  return { ...dto, uploadFileTypes: t };
}

@Injectable()
export class RolesService extends ServiceAbstract<RoleEntity> {
  constructor(
    @InjectRepository(RoleEntity)
    public repository: Repository<RoleEntity>,
    protected moduleRef: ModuleRef,
  ) {
    super(moduleRef);
    this.logger.setContext(RolesService.name);
  }

  /**
   * Creates a new role.
   * @param createRoleDto - DTO containing details for the new role.
   * @returns Promise resolving to the created RoleEntity.
   */
  async create(createRoleDto: CreateRoleDto): Promise<RoleEntity> {
    return this.repository.save(withFileTypes(createRoleDto));
  }

  /**
   * Finds a role by its ID.
   * @param id - Unique identifier of the role.
   * @returns Promise resolving to the RoleEntity or null if not found.
   */
  async _findOne(id: number): Promise<RoleEntity | null> {
    return super.findOne({ id }, ['permission']);
  }

  /**
   * Updates an existing role by its ID. Uses preload to merge existing and new properties.
   * @param id - Unique identifier of the role to update.
   * @param updateRoleDto - DTO containing updated role properties.
   * @returns Promise resolving to the updated RoleEntity.
   * @throws NotFoundException if the role does not exist.
   */
  async update(id: number, updateRoleDto: UpdateRoleDto): Promise<RoleEntity> {
    return this.repository.manager.transaction(async (m) => {
      const role = await m.preload(RoleEntity, {
        id,
        ...withFileTypes(updateRoleDto),
      });
      if (!role) {
        throw new NotFoundException(`Role with id ${id} not found`);
      }
      const saved = await m.save(RoleEntity, role);
      // Права и политика устройства роли влияют на токены её пользователей.
      await this.moduleRef.get(PolicyVersionService, { strict: false }).bump(m);
      return saved;
    });
  }
  /**
   * Counts everything that would keep the database from dropping the role.
   *
   * Four foreign keys point at role.id with ON DELETE NO ACTION — user.roleId,
   * lead_entity.assignRoleId and both plan.defaultRoleId and plan.assignRoleId.
   * Every other reference (the permission, widget and kanban join tables)
   * cascades and needs no check.
   *
   * Soft-deleted users are not counted: they are gone as far as the
   * application is concerned. Their rows do still hold the foreign key, which
   * is why remove() detaches them before deleting.
   */
  private async countRoleHolders(
    id: number,
    manager: EntityManager = this.repository.manager,
  ) {
    const users = await manager.count(User, { where: { roles: { id } } });
    const deptRows: { n: number }[] = await manager.query(
      'SELECT COUNT(*)::int AS n FROM department_role WHERE "roleId" = $1',
      [id],
    );
    const departments = deptRows[0]?.n ?? 0;
    return { users, departments, total: users + departments };
  }

  /**
   * Removes a role by its ID.
   *
   * Refuses for the protected `superuser` role or while active users or departments still
   * reference the role, rather than letting the foreign key violation surface as a 500.
   */
  async remove(
    id: number,
    actor = 'system',
    reason: string | null = null,
  ): Promise<DeleteRecordResponseDto> {
    return this.repository.manager.transaction(async (m) => {
      const role = await m.findOne(RoleEntity, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!role) {
        throw new NotFoundException({
          code: 'unknown_role',
          message: `Role with id ${id} not found`,
        });
      }
      if (role.name === 'superuser') {
        throw new ConflictException({
          code: 'protected_role',
          message: 'superuser role cannot be deleted',
        });
      }

      const holders = await this.countRoleHolders(id, m);
      if (holders.total > 0) {
        throw new ConflictException({
          code: 'role_in_use',
          message: 'Role is still in use and cannot be deleted',
          holders: {
            users: holders.users,
            departments: holders.departments,
          },
          params: {
            users: holders.users,
            departments: holders.departments,
          },
        });
      }

      // Мягко удалённые пользователи не считаются держателями, но их связь с ролью удаляется вместе с ролью.
      await m.query('DELETE FROM user_role WHERE "roleId" = $1', [id]);

      const deleteResult = await m.delete(RoleEntity, id);
      await this.moduleRef
        .get(PolicyVersionService, { strict: false })
        .bump(m);
      await this.moduleRef.get(AuditService, { strict: false }).record(m, {
        actor,
        action: 'role.deleted',
        subjectType: 'role',
        subjectId: String(id),
        reason,
        details: {
          name: role.name,
          description: role.description,
        },
      });
      return { amountDeleted: deleteResult.affected || 0 };
    });
  }
}
