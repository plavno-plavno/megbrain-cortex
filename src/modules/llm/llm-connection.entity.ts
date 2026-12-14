import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { LlmProviderKind } from '@megabrain/contracts/cortex';

export interface LlmModel {
  id: string;
  label?: string;
  costMultiplier?: number;
}

/**
 * LLM connection in system settings. `id` is the routing key (`AgentSpec.model.provider`).
 * The API key is stored in vault; only a `path#field` reference is kept here.
 */
@Entity({ name: 'llm_connection' })
export class LlmConnection {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  id: string;

  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ type: 'varchar', length: 30 })
  kind: LlmProviderKind;

  @Column({ type: 'varchar', length: 1000 })
  baseUrl: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  secretRef: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  models: LlmModel[];

  @Column({ type: 'boolean', default: false })
  isDefault: boolean;

  @Column({ type: 'varchar', length: 200, nullable: true })
  defaultModel: string | null;

  @Column({ type: 'varchar', length: 10, default: 'open' })
  status: 'open' | 'closed';

  @Column({ type: 'timestamptz', nullable: true })
  checkedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
