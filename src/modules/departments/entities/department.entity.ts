import {
  Column,
  CreateDateColumn,
  Entity,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

import { EntityHelper } from '@utils/entity-helper';
import {
  type Organization as OrganizationType,
  Organization,
} from '@organizationsModule/entities/organization.entity';

@Entity('departments')
export class Department extends EntityHelper {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({
    type: String,
    nullable: false,
    unique: true,
  })
  name: string;

  @ManyToOne(() => Organization, {
    onDelete: 'CASCADE',
  })
  organization?: OrganizationType;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
