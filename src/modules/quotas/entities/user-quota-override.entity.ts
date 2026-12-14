import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * Personal user quota override taking precedence over role limits and tenant defaults
 * while active (`expires_at IS NULL OR expires_at > now()`).
 */
@Entity({ name: 'user_quota_override' })
export class UserQuotaOverride {
  @PrimaryColumn({ name: 'user_id', type: 'int' })
  userId: number;

  @Column({ name: 'session_quota_units', type: 'bigint', nullable: true })
  sessionQuotaUnits: string | null;

  @Column({ name: 'weekly_quota_units', type: 'bigint', nullable: true })
  weeklyQuotaUnits: string | null;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt: Date | null;

  @Column({ name: 'note', type: 'text', nullable: true })
  note: string | null;

  @Column({ name: 'updated_by', type: 'varchar', length: 100 })
  updatedBy: string;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
