import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'agent_watch' })
export class AgentWatch {
  @PrimaryColumn({ name: 'watch_id', type: 'varchar', length: 200 })
  watchId: string;

  @Column({ type: 'varchar', length: 100 })
  tenant: string;

  @Index('IDX_agent_watch_user_id')
  @Column({ name: 'user_id', type: 'int', nullable: true })
  userId: number | null;

  @Column({ name: 'user_ref', type: 'varchar', length: 100 })
  userRef: string;

  @Index('IDX_agent_watch_department_id')
  @Column({ name: 'department_id', type: 'int', nullable: true })
  departmentId: number | null;

  @Column({ name: 'agent_id', type: 'varchar', length: 100 })
  agentId: string;

  @Column({ name: 'agent_version', type: 'int', default: 0 })
  agentVersion: number;

  @Index('IDX_agent_watch_status')
  @Column({ type: 'varchar', length: 32, default: 'active' })
  status: string;

  @Column({ type: 'int', default: 0 })
  checks: number;

  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt: Date | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;
}
