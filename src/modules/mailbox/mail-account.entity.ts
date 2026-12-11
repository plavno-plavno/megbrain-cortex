import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '@usersModule/entities/user.entity';
import type { MailProviderId } from '@config/mailbox.config';

/**
 * User mailbox connected for notifications (one per user). The refresh token is stored only in vault
 * at `secretPath`, not in the database.
 */
@Entity({ name: 'mail_account' })
export class MailAccount {
  @PrimaryGeneratedColumn()
  id: number;

  @OneToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn()
  user: User;

  @Column({ type: 'varchar', length: 16 })
  provider: MailProviderId;

  @Column({ type: 'varchar', length: 320 })
  address: string;

  /** `connected` — active; `reauth_required` — provider rejected token refresh. */
  @Column({ type: 'varchar', length: 16, default: 'connected' })
  state: 'connected' | 'reauth_required';

  @Column({ type: 'varchar', length: 200 })
  secretPath: string;

  @CreateDateColumn({ type: 'timestamptz' })
  connectedAt: Date;
}
