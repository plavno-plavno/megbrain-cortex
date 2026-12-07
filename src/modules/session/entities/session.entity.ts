import {
  CreateDateColumn,
  Entity,
  Index,
  ManyToOne,
  PrimaryGeneratedColumn,
  DeleteDateColumn,
  Column,
} from 'typeorm';
import { type User as UserType, User } from '@usersModule/entities/user.entity';
import { EntityHelper } from '@utils/entity-helper';
import { Device } from '@modules/devices/device.entity';

@Entity()
export class Session extends EntityHelper {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => User, {
    eager: true,
  })
  @Index()
  user: UserType;

  @Column({
    default: false,
  })
  isTwoFAAuthenticated: boolean;

  /** Устройство сессии (design, решение 9б): отзыв устройства отзывает его сессии. */
  @ManyToOne(() => Device, { nullable: true, eager: true, onDelete: 'CASCADE' })
  @Index()
  device?: Device | null;

  @CreateDateColumn()
  createdAt: Date;

  @DeleteDateColumn()
  deletedAt: Date;
}
