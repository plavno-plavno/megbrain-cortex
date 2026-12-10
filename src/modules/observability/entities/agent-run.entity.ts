import {
  Column,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'agent_run' })
@Index('IDX_agent_run_tenant_started', ['tenant', 'startedAt'])
export class AgentRun {
  @PrimaryColumn({ name: 'run_id', type: 'varchar', length: 200 })
  runId: string;

  @Column({ type: 'varchar', length: 100 })
  tenant: string;

  @Index('IDX_agent_run_user_id')
  @Column({ name: 'user_id', type: 'int', nullable: true })
  userId: number | null;

  @Index('IDX_agent_run_user_ref')
  @Column({ name: 'user_ref', type: 'varchar', length: 100 })
  userRef: string;

  @Index('IDX_agent_run_department_id')
  @Column({ name: 'department_id', type: 'int', nullable: true })
  departmentId: number | null;

  @Index('IDX_agent_run_agent_id')
  @Column({ name: 'agent_id', type: 'varchar', length: 100 })
  agentId: string;

  @Column({ name: 'agent_version', type: 'int', default: 0 })
  agentVersion: number;

  @Column({ type: 'varchar', length: 32, nullable: true })
  kind: string | null;

  @Index('IDX_agent_run_parent_run_id')
  @Column({
    name: 'parent_run_id',
    type: 'varchar',
    length: 200,
    nullable: true,
  })
  parentRunId: string | null;

  @Index('IDX_agent_run_space_id')
  @Column({ name: 'space_id', type: 'varchar', length: 200, nullable: true })
  spaceId: string | null;

  @Column({ name: 'thread_id', type: 'varchar', length: 200, nullable: true })
  threadId: string | null;

  @Column({
    name: 'conversation_id',
    type: 'varchar',
    length: 200,
    nullable: true,
  })
  conversationId: string | null;

  @Column({
    name: 'model_provider',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  modelProvider: string | null;

  @Column({ name: 'model_id', type: 'varchar', length: 200, nullable: true })
  modelId: string | null;

  @Index('IDX_agent_run_status')
  @Column({ type: 'varchar', length: 32, default: 'running' })
  status: string;

  @Column({ name: 'error_code', type: 'varchar', length: 100, nullable: true })
  errorCode: string | null;

  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @Column({ type: 'int', default: 0 })
  steps: number;

  @Column({ name: 'input_tokens', type: 'bigint', default: '0' })
  inputTokens: string;

  @Column({ name: 'output_tokens', type: 'bigint', default: '0' })
  outputTokens: string;

  @Column({ name: 'total_tokens', type: 'bigint', default: '0' })
  totalTokens: string;

  @Column({ name: 'duration_ms', type: 'int', nullable: true })
  durationMs: number | null;

  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt: Date | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
