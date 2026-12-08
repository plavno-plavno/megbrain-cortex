import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '@usersModule/entities/user.entity';

export type DeviceStatus = 'active' | 'revoked';

/** Устройство десктоп-клиента (design, решение 9б). `deviceId` генерирует клиент. */
@Entity({ name: 'device' })
export class Device {
  @PrimaryGeneratedColumn()
  id: number;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 128 })
  deviceId: string;

  @ManyToOne(() => User, { nullable: false, onDelete: 'CASCADE', eager: false })
  @Index()
  user: User;

  @Column({ type: 'varchar', length: 200 })
  name: string;

  @Column({ type: 'varchar', length: 50 })
  platform: string;

  @Column({ type: 'varchar', length: 16, default: 'active' })
  status: DeviceStatus;

  @CreateDateColumn({ type: 'timestamptz' })
  registeredAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  lastSeenAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  /** Кто отозвал (`user:42`), для показа в консоли; `null` — не отзывалось или отозвано отключением. */
  @Column({ type: 'varchar', length: 200, nullable: true })
  revokedBy: string | null;
}
