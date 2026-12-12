import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import type { RiskClass, ToolRegistration } from '@megabrain/contracts/cortex';

export type ToolQueue = ToolRegistration['tools'][number]['queue'];
export type ToolAutoAttach = 'none' | 'client-facing';

/** Built-in worker tool (tool-registry, "Built-in tool record"). */
@Entity({ name: 'builtin_tool' })
@Unique(['name', 'version'])
export class BuiltinTool {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Column({ type: 'int' })
  version: number;

  @Column({ type: 'varchar', length: 20 })
  queue: ToolQueue;

  @Column({ type: 'text', default: '' })
  description: string;

  /** Risk class is assigned by an administrator (or fixed by the platform when `managedByPlatform = true`). */
  @Column({ type: 'varchar', length: 20, nullable: true })
  riskClass: RiskClass | null;

  /** Assignable exclusively to platform system agents (rejected on custom agent specs and hidden in builder). */
  @Column({ type: 'boolean', default: false })
  systemOnly: boolean;

  /** Automatic inclusion rule in capability tokens (`client-facing` for `page.create@1`, `doc.*@1`). */
  @Column({ type: 'varchar', length: 32, default: 'none' })
  autoAttach: ToolAutoAttach;

  /** Platform-owned tool: risk class is immutable and cannot be denied via tenant policy in Stage 1. */
  @Column({ type: 'boolean', default: false })
  managedByPlatform: boolean;

  /** Optional JSON Schema descriptor of tool input parameters. */
  @Column({ type: 'jsonb', nullable: true })
  inputSchema: Record<string, unknown> | null;

  /** Optional JSON Schema descriptor of tool output payload. */
  @Column({ type: 'jsonb', nullable: true })
  outputSchema: Record<string, unknown> | null;

  /** Worker release that first registered the tool. */
  @Column({ type: 'varchar', length: 200 })
  release: string;

  @CreateDateColumn({ type: 'timestamptz' })
  registeredAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

export const toolKey = (t: Pick<BuiltinTool, 'name' | 'version'>) =>
  `${t.name}@${t.version}`;
