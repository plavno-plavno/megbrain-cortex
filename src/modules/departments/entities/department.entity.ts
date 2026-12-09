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

  /** Имя уникально среди неархивированных департаментов одного родителя (org-structure, «Дерево департаментов»). */
  @Column({ type: String, nullable: false })
  name: string;

  @ManyToOne(() => Department, { nullable: true, onDelete: 'RESTRICT' })
  parent?: Department | null;

  @RelationId((d: Department) => d.parent)
  parentId: number | null;

  /** `manual` — ведёт администратор; `directory` — создан синхронизацией, имя и место меняет только она. */
  @Column({ type: 'varchar', length: 16, default: 'manual' })
  source: DepartmentSource;

  /** Идентификатор в каталоге: `objectGUID` подразделения или `attr:{значение}`. */
  @Column({ type: 'varchar', length: 200, nullable: true })
  externalId: string | null;

  /** Департамент из каталога, пропавший из него: скрыт из выбора, роли сохраняются. */
  @Column({ type: 'timestamptz', nullable: true })
  archivedAt: Date | null;

  /** Путь от корня до департамента включительно; ведёт триггер базы (миграция OrgStructure). */
  @Column({
    type: 'int',
    array: true,
    insert: false,
    update: false,
    select: false,
  })
  ancestors?: number[];

  @ManyToOne(() => Organization, {
    onDelete: 'CASCADE',
  })
  organization?: OrganizationType;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
