import {
  Column,
  CreateDateColumn,
  Entity,
  ManyToOne,
  PrimaryGeneratedColumn,
  RelationId,
  UpdateDateColumn,
} from 'typeorm';

import { EntityHelper } from '@utils/entity-helper';
import {
  type Organization as OrganizationType,
  Organization,
} from '@organizationsModule/entities/organization.entity';

export type DepartmentSource = 'manual' | 'directory';

@Entity('departments')
export class Department extends EntityHelper {
  @PrimaryGeneratedColumn()
  id: number;

  /** Name is unique among non-archived departments under the same parent (org-structure, "Department tree"). */
  @Column({ type: String, nullable: false })
  name: string;

  @ManyToOne(() => Department, { nullable: true, onDelete: 'RESTRICT' })
  parent?: Department | null;

  @RelationId((d: Department) => d.parent)
  parentId: number | null;

  /** `manual` — managed by administrator; `directory` — created by sync, which alone updates its name and parent. */
  @Column({ type: 'varchar', length: 16, default: 'manual' })
  source: DepartmentSource;

  /** Directory identifier: organizational unit `objectGUID` or `attr:{value}`. */
  @Column({ type: 'varchar', length: 200, nullable: true })
  externalId: string | null;

  /** Directory department missing from the directory: hidden from selection, roles are preserved. */
  @Column({ type: 'timestamptz', nullable: true })
  archivedAt: Date | null;

  /** Path from root through the department inclusive; maintained by a database trigger (OrgStructure migration). */
  @Column({
    type: 'int',
    array: true,
    insert: false,
    update: false,
    select: false,
  })
  ancestors?: number[];

  /** Hierarchical department weighted token budgets (token-quotas). */
  @Column({ name: 'session_quota_units', type: 'bigint', nullable: true })
  sessionQuotaUnits: string | null;

  @Column({ name: 'weekly_quota_units', type: 'bigint', nullable: true })
  weeklyQuotaUnits: string | null;

  @ManyToOne(() => Organization, {
    onDelete: 'CASCADE',
  })
  organization?: OrganizationType;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
