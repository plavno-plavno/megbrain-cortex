import {
  PermissionConfiguration,
  RoutePayloadInterface,
} from '@config/permission-config';
import { PermissionEntity } from '@modules/permission/entities/permission.entity';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

@Injectable()
export class RolesSeedService {
  constructor(
    @InjectRepository(RoleEntity)
    private repository: Repository<RoleEntity>,
    @InjectRepository(PermissionEntity)
    private permissionRepository: Repository<PermissionEntity>,
  ) {}
  permissions: RoutePayloadInterface[] = [];
  async run() {
    const roles = PermissionConfiguration.roles;
    await this.repository
      .createQueryBuilder()
      .insert()
      .into(RoleEntity)
      .values(roles)
      .orIgnore()
      .execute();

    // Assign all permission to superUser
    const adminRole = await this.repository.findOne({
      where: { name: 'superuser' },
    });

    if (adminRole) {
      const adminRolePermission = await this.permissionRepository
        .createQueryBuilder('permission')
        .select('permission.id')
        .getMany();
      await this.repository.save(
        {
          id: adminRole.id,
          name: adminRole.name,
          description: adminRole.description,
          permission: adminRolePermission,
        },
        { reload: false },
      );
    }

    // Assign right permission to defaultRole
    const defaultRole = await this.repository.findOne({
      where: { name: 'normal' },
    });

    if (defaultRole) {
      const defaultRolePermission = await this.permissionRepository
        .createQueryBuilder('permission')
        .where('permission.isDefault = :isDefault', {
          isDefault: true,
        })
        .select('permission.id')
        .getMany();
      await this.repository.save(
        {
          id: defaultRole.id,
          name: defaultRole.name,
          description: defaultRole.description,
          permission: defaultRolePermission,
        },
        { reload: false },
      );
    }
  }
}
