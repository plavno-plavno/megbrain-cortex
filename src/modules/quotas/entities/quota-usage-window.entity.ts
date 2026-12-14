import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { QuotaScope, QuotaWindowKind } from '@megabrain/contracts/cortex';

/**
 * Active usage ledger bucket for `(scope_type, scope_id, window_kind)`.
 * At most one active row exists per tuple; expired windows reset atomically on next charge.
 */
@Entity({ name: 'quota_usage_window' })
export class QuotaUsageWindow {
  @PrimaryColumn({ name: 'scope_type', type: 'varchar', length: 16 })
  scopeType: QuotaScope;

  @PrimaryColumn({ name: 'scope_id', type: 'bigint' })
  scopeId: string;

  @PrimaryColumn({ name: 'window_kind', type: 'varchar', length: 16 })
  windowKind: QuotaWindowKind;

  @Column({ name: 'window_start', type: 'timestamptz' })
  windowStart: Date;

  @Column({ name: 'window_end', type: 'timestamptz' })
  windowEnd: Date;

  @Column({ name: 'used_units', type: 'bigint', default: '0' })
  usedUnits: string;

  @Column({ name: 'bonus_units', type: 'bigint', default: '0' })
  bonusUnits: string;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
