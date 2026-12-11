import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'usage_daily' })
export class UsageDaily {
  @Index('IDX_usage_daily_day')
  @PrimaryColumn({ type: 'date' })
  day: string;

  @PrimaryColumn({ type: 'varchar', length: 100 })
  tenant: string;

  @PrimaryColumn({ name: 'user_ref', type: 'varchar', length: 100 })
  userRef: string;

  @PrimaryColumn({ name: 'agent_id', type: 'varchar', length: 100 })
  agentId: string;

  /** Empty string `''` instead of NULL so the composite PK and ON CONFLICT work deterministically. */
  @PrimaryColumn({
    name: 'model_id',
    type: 'varchar',
    length: 200,
    default: '',
  })
  modelId: string;

  /** Empty string `''` instead of NULL for deterministic deduplication. */
  @PrimaryColumn({
    name: 'space_id',
    type: 'varchar',
    length: 200,
    default: '',
  })
  spaceId: string;

  @Index('IDX_usage_daily_user_id')
  @Column({ name: 'user_id', type: 'int', nullable: true })
  userId: number | null;

  @Index('IDX_usage_daily_department_id')
  @Column({ name: 'department_id', type: 'int', nullable: true })
  departmentId: number | null;

  @Column({
    name: 'model_provider',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  modelProvider: string | null;

  @Column({ name: 'runs_count', type: 'int', default: 0 })
  runsCount: number;

  @Column({ name: 'turns_count', type: 'int', default: 0 })
  turnsCount: number;

  @Column({ name: 'tool_calls_count', type: 'int', default: 0 })
  toolCallsCount: number;

  @Column({ name: 'denied_count', type: 'int', default: 0 })
  deniedCount: number;

  @Column({ name: 'input_tokens', type: 'bigint', default: '0' })
  inputTokens: string;

  @Column({ name: 'output_tokens', type: 'bigint', default: '0' })
  outputTokens: string;

  @Column({ name: 'total_tokens', type: 'bigint', default: '0' })
  totalTokens: string;
}
