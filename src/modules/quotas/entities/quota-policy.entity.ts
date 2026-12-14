import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * Singleton tenant-wide quota policy (`id = 1`): session window length, weekly reset schedule,
 * token weighting coefficients, default user quotas, and optional tenant-wide caps.
 */
@Entity({ name: 'quota_policy' })
export class QuotaPolicy {
  @PrimaryColumn({ type: 'int', default: 1 })
  id: number;

  @Column({ name: 'session_window_hours', type: 'int', default: 5 })
  sessionWindowHours: number;

  /** ISO weekday 1 (Monday) .. 7 (Sunday). */
  @Column({ name: 'weekly_reset_day', type: 'int', default: 1 })
  weeklyResetDay: number;

  /** Reset hour 0..23 in `timezone`. */
  @Column({ name: 'weekly_reset_hour', type: 'int', default: 0 })
  weeklyResetHour: number;

  @Column({ name: 'timezone', type: 'varchar', length: 64, default: 'UTC' })
  timezone: string;

  @Column({
    name: 'input_weight',
    type: 'double precision',
    default: 0.25,
  })
  inputWeight: number;

  @Column({
    name: 'cached_input_weight',
    type: 'double precision',
    default: 0.05,
  })
  cachedInputWeight: number;

  @Column({
    name: 'output_weight',
    type: 'double precision',
    default: 1.0,
  })
  outputWeight: number;

  @Column({
    name: 'default_session_quota_units',
    type: 'bigint',
    nullable: true,
  })
  defaultSessionQuotaUnits: string | null;

  @Column({
    name: 'default_weekly_quota_units',
    type: 'bigint',
    nullable: true,
  })
  defaultWeeklyQuotaUnits: string | null;

  @Column({
    name: 'tenant_session_quota_units',
    type: 'bigint',
    nullable: true,
  })
  tenantSessionQuotaUnits: string | null;

  @Column({ name: 'tenant_weekly_quota_units', type: 'bigint', nullable: true })
  tenantWeeklyQuotaUnits: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
