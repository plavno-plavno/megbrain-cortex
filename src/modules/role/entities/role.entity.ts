import {
  Column,
  Entity,
  JoinTable,
  ManyToMany,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

import { PermissionEntity } from '@modules/permission/entities/permission.entity';
import { EntityHelper } from '@utils/entity-helper';
import { ApiProperty } from '@nestjs/swagger';

@Entity({
  name: 'role',
})
@Unique(['name'])
export class RoleEntity extends EntityHelper {
  @ApiProperty({ example: 1 })
  @PrimaryGeneratedColumn()
  id: number;

  @Column('varchar', { length: 100 })
  name: string;

  @Column('text')
  description: string;

  /** Политика устройства (device-registry): можно ли открывать папки. */
  @Column({ type: 'boolean', default: false })
  allowRoots: boolean;

  /** Разрешена ли запись (инструментов записи на этапе 1 нет, значение хранится и отдаётся). */
  @Column({ type: 'boolean', default: false })
  allowWrite: boolean;

  /** Расширения файлов для отправки в пространство (без точки, нижний регистр); `*` — любые. */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  uploadFileTypes: string[];

  /**
   * Права по умолчанию, которые сид типовых ролей уже выдал этой роли. Новые права (маршрут появился в
   * следующей версии) сид досыпает, а снятое администратором не возвращает.
   */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  seededPermissions: string[];

  @ManyToMany(() => PermissionEntity, (permission) => permission.role)
  @JoinTable({
    name: 'role_permission',
    joinColumn: {
      name: 'roleId',
      referencedColumnName: 'id',
    },
    inverseJoinColumn: {
      name: 'permissionId',
      referencedColumnName: 'id',
    },
  })
  permission: PermissionEntity[];

  constructor(data?: Partial<RoleEntity>) {
    super();
    if (data) {
      Object.assign(this, data);
    }
  }
}
