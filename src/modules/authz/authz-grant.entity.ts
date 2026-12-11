import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { RoleEntity } from '@modules/role/entities/role.entity';

/** Permission `resource:action[:qualifier]` assigned to a nova role (design, decision 2). */
@Entity({ name: 'authz_grant' })
@Index(['role', 'permission'], { unique: true })
export class AuthzGrant {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => RoleEntity, { onDelete: 'CASCADE', nullable: false })
  role: RoleEntity;

  @Column({ type: 'varchar', length: 300 })
  permission: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
