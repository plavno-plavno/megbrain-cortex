import { RoleEntity } from '@modules/role/entities/role.entity';
import { EntityHelper } from '@utils/entity-helper';
import {
  Column,
  CreateDateColumn,
  Entity,
  ManyToMany,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

@Entity({
  name: 'permission',
})
@Unique(['description'])
export class PermissionEntity extends EntityHelper {
  @PrimaryGeneratedColumn()
  id: number;

  @CreateDateColumn()
  createdAt: Date;

  @Column('varchar', { length: 100 })
  resource: string;

  @Column()
  description: string;

  // Null for a capability permission — one that a role can be granted but that
  // belongs to no route. See the @CapabilityPermission decorator.
  @Column({ nullable: true, type: 'varchar' })
  path: string | null;

  @Column('varchar', {
    default: 'get',
    length: 20,
  })
  method: string;

  @Column('boolean', {
    default: false,
  })
  isDefault: boolean;

  @ManyToMany(() => RoleEntity, (role) => role.permission, { cascade: true })
  role: RoleEntity[];

  constructor(data?: Partial<PermissionEntity>) {
    super();
    if (data) {
      Object.assign(this, data);
    }
  }
}
