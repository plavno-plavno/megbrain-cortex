import { PermissionEntity } from '@modules/permission/entities/permission.entity';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Like, Repository } from 'typeorm';
import { SUPERUSER_ROLE, TYPICAL_ROLES } from './typical-roles';

@Injectable()
export class RolesSeedService {
  constructor(
    @InjectRepository(RoleEntity)
    private repository: Repository<RoleEntity>,
    @InjectRepository(PermissionEntity)
    private permissionRepository: Repository<PermissionEntity>,
  ) {}

  async run() {
    // Оператор платформы получает все права при каждом запуске сида.
    await this.repository
      .createQueryBuilder()
      .insert()
      .into(RoleEntity)
      .values([{ ...SUPERUSER_ROLE }])
      .orIgnore()
      .execute();
    const all = await this.permissionRepository.find({ select: { id: true } });
    await this.repository.save(
      { id: SUPERUSER_ROLE.id, permission: all },
      { reload: false },
    );

    // Типовые роли: только на чистой базе (существующую роль администратор мог изменить).
    const defaults = await this.permissionRepository.find({
      where: { isDefault: true },
      select: { id: true },
    });
    // База, засеянная до cortex, несёт роль nova `normal` — это сотрудник: переименовать, сохранив связи.
    const legacy = await this.repository.findOne({ where: { name: 'normal' } });
    if (
      legacy &&
      !(await this.repository.findOne({ where: { name: 'employee' } }))
    ) {
      const employee = TYPICAL_ROLES.find((r) => r.name === 'employee');
      await this.repository.update(
        { id: legacy.id },
        { name: 'employee', description: 'Сотрудник', ...employee?.device },
      );
    }
    for (const r of TYPICAL_ROLES) {
      const exists = await this.repository.findOne({ where: { name: r.name } });
      if (exists) continue;
      const admin = r.admin.includes('*')
        ? await this.permissionRepository.find({
            where: { description: Like('admin:%') },
            select: { id: true },
          })
        : r.admin.length
          ? await this.permissionRepository.find({
              where: { description: In([...r.admin]) },
              select: { id: true },
            })
          : [];
      await this.repository.save(
        this.repository.create({
          name: r.name,
          description: r.description,
          ...r.device,
          permission: [...defaults, ...admin],
        }),
      );
    }
    await this.repository.query(
      `SELECT setval(pg_get_serial_sequence('role','id'), GREATEST((SELECT MAX(id) FROM role), 1))`,
    );
  }
}
