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
 * Подключённый для уведомлений ящик пользователя (один на пользователя). Refresh-токен — только в vault
 * по `secretPath`, в базе его нет.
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

  /** `connected` — работает; `reauth_required` — провайдер отверг обновление токена. */
  @Column({ type: 'varchar', length: 16, default: 'connected' })
  state: 'connected' | 'reauth_required';

  @Column({ type: 'varchar', length: 200 })
  secretPath: string;

  @CreateDateColumn({ type: 'timestamptz' })
  connectedAt: Date;
}
