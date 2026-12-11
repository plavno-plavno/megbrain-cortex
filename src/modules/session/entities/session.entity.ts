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

  /** Session device (design, decision 9b): revoking a device revokes its sessions. */
  @ManyToOne(() => Device, { nullable: true, eager: true, onDelete: 'CASCADE' })
  @Index()
  device?: Device | null;

  /** OAuth client that obtained the session; set for MCP client sessions (cortex-mcp-server). */
  @Column({ type: 'varchar', length: 64, nullable: true })
  clientId?: string | null;

  /** Session channel: `mcp` — token is valid only on `/mcp`; empty — regular session. */
  @Column({ type: 'varchar', length: 16, nullable: true })
  channel?: string | null;

  /** Last access timestamp (updated for MCP sessions at most once per minute). */
  @Column({ type: 'timestamptz', nullable: true })
  lastSeenAt?: Date | null;

  // timestamptz: without timezone, DB values (UTC) were read as the process local time.
  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @DeleteDateColumn({ type: 'timestamptz' })
  deletedAt: Date;
}
