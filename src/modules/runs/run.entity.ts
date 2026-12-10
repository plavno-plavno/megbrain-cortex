import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { GrantedTool } from '@megabrain/contracts/cortex';

/**
 * Политика клиента этапа 1 (design, решение 9): запрещённые инструменты и потолки лимитов. Одна строка на
 * установку (`id = 1`).
 */
@Entity({ name: 'tenant_policy' })
export class TenantPolicy {
  @PrimaryColumn({ type: 'int', default: 1 })
  id: number;

  /** Ключи как в правах запуска: `web.fetch@1`, `mcp:erp/po.create`; `mcp:erp/*` — все инструменты подключения. */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  deniedTools: string[];

  @Column({ type: 'int', nullable: true })
  maxSteps: number | null;

  @Column({ type: 'int', nullable: true })
  maxTokens: number | null;

  @Column({ type: 'int', nullable: true })
  maxRunSeconds: number | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

/** Запуск, которому выдавались полномочия (run-authorization). */
@Entity({ name: 'run_grant' })
export class RunGrant {
  @PrimaryColumn({ type: 'varchar', length: 200 })
  runId: string;

  @Column({ type: 'int' })
  userId: number;

  @Column({ type: 'varchar', length: 100 })
  agentId: string;

  /** Версия последнего выданного токена. */
  @Column({ type: 'int' })
  version: number;

  @Column({ type: 'varchar', length: 200, nullable: true })
  parentRunId: string | null;

  @Column({ name: 'space_id', type: 'varchar', length: 64, nullable: true })
  spaceId: string | null;

  @Column({ name: 'thread_id', type: 'varchar', length: 200, nullable: true })
  threadId: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

/** Выданный набор прав: по хэшу из токена runtime получает именно его, а не пересчитанный. */
@Entity({ name: 'run_permission_set' })
@Index(['runId', 'hash'], { unique: true })
export class RunPermissionSet {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 200 })
  runId: string;

  @Column({ type: 'varchar', length: 80 })
  hash: string;

  @Column({ type: 'jsonb' })
  tools: GrantedTool[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
