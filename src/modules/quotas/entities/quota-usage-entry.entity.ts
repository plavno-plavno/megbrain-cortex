import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/**
 * Idempotency ledger entry for `POST /internal/v1/runs/:runId/usage`, keyed by `(run_id, step_id)`.
 */
@Entity({ name: 'quota_usage_entry' })
export class QuotaUsageEntry {
  @PrimaryColumn({ name: 'run_id', type: 'varchar', length: 200 })
  runId: string;

  @PrimaryColumn({ name: 'step_id', type: 'varchar', length: 200 })
  stepId: string;

  @Column({ name: 'user_id', type: 'int' })
  userId: number;

  @Column({
    name: 'department_ids',
    type: 'int',
    array: true,
    default: () => "'{}'",
  })
  departmentIds: number[];

  @Column({ name: 'model_provider', type: 'varchar', length: 100 })
  modelProvider: string;

  @Column({ name: 'model_id', type: 'varchar', length: 200 })
  modelId: string;

  @Column({ name: 'input_tokens', type: 'int' })
  inputTokens: number;

  @Column({ name: 'cached_input_tokens', type: 'int', default: 0 })
  cachedInputTokens: number;

  @Column({ name: 'output_tokens', type: 'int' })
  outputTokens: number;

  @Column({ name: 'weighted_units', type: 'bigint' })
  weightedUnits: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
