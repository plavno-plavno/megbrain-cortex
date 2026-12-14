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

  /** Device policy (device-registry): whether opening folders is allowed. */
  @Column({ type: 'boolean', default: false })
  allowRoots: boolean;

  /** Whether write access is allowed (no write tools in stage 1; value is stored and returned). */
  @Column({ type: 'boolean', default: false })
  allowWrite: boolean;

  /** Allowed file extensions for uploading to a space (no leading dot, lowercase); `*` for any. */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  uploadFileTypes: string[];

  /** Role run limits (agent-catalog "Unified spec validation", run-authorization "Limits"). */
  @Column({ type: 'int', default: 200 })
  maxSteps: number;

  @Column({ type: 'int', default: 5_000_000 })
  maxTokens: number;

  /** Maximum run duration, in seconds. */
  @Column({ type: 'int', default: 14_400 })
  maxRunSeconds: number;

  /** Personal space storage quota, in bytes (user-provisioning, "Role-based quotas"). */
  @Column({ type: 'bigint', default: 5_368_709_120 })
  spaceQuotaBytes: string;

  /** Renewable weighted token quotas (token-quotas): nullable = inherit tenant policy defaults / unlimited. */
  @Column({ name: 'session_quota_units', type: 'bigint', nullable: true })
  sessionQuotaUnits: string | null;

  @Column({ name: 'weekly_quota_units', type: 'bigint', nullable: true })
  weeklyQuotaUnits: string | null;

  /**
   * Default permissions already granted to this role by the built-in roles seed. Newly added permissions
   * (from routes introduced in a newer version) are backfilled by the seed, while permissions revoked by an admin are not restored.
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
