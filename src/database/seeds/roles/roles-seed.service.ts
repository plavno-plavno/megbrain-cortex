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
    // Platform operator receives all permissions on every seed run.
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

    // Built-in roles: created with default permissions on a fresh DB; for existing ones, the seed only adds permissions
    // it had not granted before (new routes), without restoring those revoked by an admin.
    const defaults = await this.permissionRepository.find({
      where: { isDefault: true },
    });
    // A DB seeded before cortex has the nova `normal` role — that is employee: rename it while preserving relations.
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
      let admin: PermissionEntity[] = [];
      if (r.admin.includes('*')) {
        const wildcard = await this.permissionRepository.find({
          where: { description: Like('admin:%') },
        });
        const extraNames = r.admin.filter((x) => x !== '*');
        const extra = extraNames.length
          ? await this.permissionRepository.find({
              where: { description: In(extraNames) },
            })
          : [];
        const seen = new Set<number>();
        admin = [...wildcard, ...extra].filter((p) =>
          seen.has(p.id) ? false : (seen.add(p.id), true),
        );
      } else if (r.admin.length) {
        admin = await this.permissionRepository.find({
          where: { description: In([...r.admin]) },
        });
      }
      const wanted = [...defaults, ...admin];
      const exists = await this.repository.findOne({
        where: { name: r.name },
        relations: { permission: true },
      });
      if (!exists) {
        await this.repository.save(
          this.repository.create({
            name: r.name,
            description: r.description,
            ...r.device,
            permission: wanted,
            seededPermissions: wanted.map((p) => p.description),
          }),
        );
        continue;
      }
      const seeded = new Set(exists.seededPermissions ?? []);
      const fresh = wanted.filter((p) => !seeded.has(p.description));
      if (fresh.length === 0) continue;
      const have = new Set(exists.permission.map((p) => p.id));
      exists.permission = [
        ...exists.permission,
        ...fresh.filter((p) => !have.has(p.id)),
      ];
      exists.seededPermissions = [
        ...seeded,
        ...fresh.map((p) => p.description),
      ];
      await this.repository.save(exists);
    }
    await this.repository.query(
      `SELECT setval(pg_get_serial_sequence('role','id'), GREATEST((SELECT MAX(id) FROM role), 1))`,
    );
  }
}
