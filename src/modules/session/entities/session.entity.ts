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

  /** OAuth-клиент, получивший сессию; задан для сессий MCP-клиентов (cortex-mcp-server). */
  @Column({ type: 'varchar', length: 64, nullable: true })
  clientId?: string | null;

  /** Канал сессии: `mcp` — токен действует только на `/mcp`; пусто — обычная сессия. */
  @Column({ type: 'varchar', length: 16, nullable: true })
  channel?: string | null;

  /** Последнее обращение (обновляется для сессий MCP не чаще раза в минуту). */
  @Column({ type: 'timestamptz', nullable: true })
  lastSeenAt?: Date | null;

  // timestamptz: без пояса значение из базы (UTC) читалось как местное время процесса.
  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @DeleteDateColumn({ type: 'timestamptz' })
  deletedAt: Date;
}
