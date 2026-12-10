import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '@usersModule/entities/user.entity';

export type SpaceStatus = 'active' | 'archived';

export const DEFAULT_SPACE_QUOTA_BYTES = '5368709120'; // 5 GiB

@Entity({ name: 'space' })
@Unique('UQ_space_tenant_slug', ['tenant', 'slug'])
@Index('IDX_space_tenant_status', ['tenant', 'status'])
export class Space {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  id: string;

  @Column({ type: 'varchar', length: 64 })
  tenant: string;

  @Column({ type: 'varchar', length: 100 })
  slug: string;

  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ type: 'text', default: '' })
  description: string;

  @Column({ name: 'owner_id', type: 'int' })
  ownerId: number;

  @ManyToOne(() => User, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'owner_id' })
  owner: User;

  @Column({ type: 'varchar', length: 16, default: 'active' })
  status: SpaceStatus;

  @Column({ type: 'boolean', default: false })
  orphaned: boolean;

  @Column({
    name: 'quota_bytes',
    type: 'bigint',
    default: DEFAULT_SPACE_QUOTA_BYTES,
  })
  quotaBytes: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
