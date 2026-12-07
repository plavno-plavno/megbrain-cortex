import {
  Column,
  CreateDateColumn,
  Entity,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

import { EntityHelper } from '@utils/entity-helper';
import { type User as UserType, User } from '@usersModule/entities/user.entity';
import { Department } from '@departmentsModule/entities/department.entity';

@Entity('organizations')
export class Organization extends EntityHelper {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({
    type: String,
    nullable: false,
    unique: true,
  })
  name: string;

  @Column({
    type: String,
    nullable: false,
    unique: true,
  })
  domain: string;

  @OneToMany(() => User, (user) => user.organization)
  users: UserType[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @OneToMany(() => Department, (Department) => Department.organization, {
    cascade: ['insert', 'update', 'remove'],
  })
  departments?: Department[] | null;
}
