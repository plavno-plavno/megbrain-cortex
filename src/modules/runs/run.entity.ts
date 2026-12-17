import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import {
  DEFAULT_TENANT_CONTEXT_POLICY,
  type GrantedTool,
  type TenantContextPolicy,
} from '@megabrain/contracts/cortex';

export function normalizeContextPolicy(
  raw?: Partial<TenantContextPolicy> | null,
): TenantContextPolicy {
  return {
    blockConfidentialWithExternalTools:
      raw?.blockConfidentialWithExternalTools ??
      DEFAULT_TENANT_CONTEXT_POLICY.blockConfidentialWithExternalTools,
    defaultSensitivity:
      raw?.defaultSensitivity ??
      DEFAULT_TENANT_CONTEXT_POLICY.defaultSensitivity,
    allowDepartmentPublishByUnitHead:
      raw?.allowDepartmentPublishByUnitHead ??
      DEFAULT_TENANT_CONTEXT_POLICY.allowDepartmentPublishByUnitHead,
    defaultExpirationDays:
      raw?.defaultExpirationDays !== undefined
        ? raw.defaultExpirationDays
        : DEFAULT_TENANT_CONTEXT_POLICY.defaultExpirationDays,
    allowExternalShare:
      raw?.allowExternalShare ??
      DEFAULT_TENANT_CONTEXT_POLICY.allowExternalShare,
  };
}

/**
 * Stage 1 tenant policy (design, decision 9): denied tools and limit ceilings. Single row per
 * installation (`id = 1`).
 */
@Entity({ name: 'tenant_policy' })
export class TenantPolicy {
  @PrimaryColumn({ type: 'int', default: 1 })
  id: number;

  /** Keys match run permissions: `web.fetch@1`, `mcp:erp/po.create`; `mcp:erp/*` covers all tools of a connection. */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  deniedTools: string[];

  @Column({ type: 'int', nullable: true })
  maxSteps: number | null;

  @Column({ type: 'int', nullable: true })
  maxTokens: number | null;

  @Column({ type: 'int', nullable: true })
  maxRunSeconds: number | null;

  @Column({
    name: 'context_policy',
    type: 'jsonb',
    default: () => "'{}'::jsonb",
  })
  contextPolicy?: Partial<TenantContextPolicy>;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

/** Run that was issued capabilities (run-authorization). */
@Entity({ name: 'run_grant' })
export class RunGrant {
  @PrimaryColumn({ type: 'varchar', length: 200 })
  runId: string;

  @Column({ type: 'int' })
  userId: number;

  @Column({ type: 'varchar', length: 100 })
  agentId: string;

  /** Version of the last issued token. */
  @Column({ type: 'int' })
  version: number;

  @Column({ type: 'varchar', length: 200, nullable: true })
  parentRunId: string | null;

  @Column({ name: 'space_id', type: 'varchar', length: 64, nullable: true })
  spaceId: string | null;

  @Column({ name: 'thread_id', type: 'varchar', length: 200, nullable: true })
  threadId: string | null;

  /** Whether this run serves a client dialogue (auto-attaches `page.create@1` when `page-builder` is active). */
  @Column({ name: 'client_facing', type: 'boolean', default: false })
  clientFacing: boolean;

  /** Validated read-only Space paths granted to a delegated `page-builder` run (preserved across `renew`). */
  @Column({ name: 'delegated_data_sources', type: 'jsonb', nullable: true })
  delegatedDataSources: string[] | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

/** Granted permission set: using the hash from the token, runtime fetches this exact snapshot rather than recomputing it. */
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
