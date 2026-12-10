import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'agent_run_event' })
@Index('IDX_agent_run_event_run_seq_at', ['runId', 'seq', 'at'])
export class AgentRunEvent {
  @PrimaryColumn({ name: 'event_id', type: 'varchar', length: 300 })
  eventId: string;

  @Column({ name: 'run_id', type: 'varchar', length: 200 })
  runId: string;

  @Column({ type: 'int', default: 0 })
  seq: number;

  @Column({ type: 'varchar', length: 50 })
  type: string;

  @Index('IDX_agent_run_event_at')
  @Column({ type: 'timestamptz' })
  at: Date;

  @Column({ type: 'varchar', length: 200, nullable: true })
  tool: string | null;

  @Column({
    name: 'tool_call_id',
    type: 'varchar',
    length: 200,
    nullable: true,
  })
  toolCallId: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  outcome: string | null;

  @Column({ name: 'error_code', type: 'varchar', length: 100, nullable: true })
  errorCode: string | null;

  @Column({ name: 'duration_ms', type: 'int', nullable: true })
  durationMs: number | null;

  @Column({ name: 'request_id', type: 'varchar', length: 200, nullable: true })
  requestId: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  policy: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  decision: string | null;

  @Column({ name: 'decided_by', type: 'varchar', length: 100, nullable: true })
  decidedBy: string | null;

  @Column({
    name: 'decided_by_user_id',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  decidedByUserId: string | null;

  @Column({ type: 'int', nullable: true })
  turn: number | null;

  @Column({ type: 'int', nullable: true })
  steps: number | null;

  @Column({ name: 'usage_json', type: 'jsonb', nullable: true })
  usageJson: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  } | null;

  @Column({ name: 'artifact_path', type: 'text', nullable: true })
  artifactPath: string | null;
}
