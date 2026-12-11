import {
  Column,
  CreateDateColumn,
  Entity,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '@usersModule/entities/user.entity';

export type AgentStatus = 'active' | 'stopped';
/** Origin of the agent: tenant-created or supplied by the platform. */
export type AgentOrigin = 'tenant' | 'platform';
/** Kind of the agent: custom or platform system agent. */
export type AgentKind = 'custom' | 'system';
/** Where versions come from: CI, console builder, or platform releases. */
export type AgentSource = 'ci' | 'builder' | 'platform';

/** Client agent (agent-catalog, "Agent and its versions"). */
@Entity({ name: 'agent' })
export class Agent {
  /** Agent name from the spec (`supplier-monitor`). */
  @PrimaryColumn({ type: 'varchar', length: 100 })
  id: string;

  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ type: 'text', default: '' })
  description: string;

  /** Responsible human owner (`null` only for `origin = 'platform' AND kind = 'system'`). */
  @ManyToOne(() => User, { nullable: true, onDelete: 'RESTRICT' })
  owner: User | null;

  @Column({ type: 'varchar', length: 20, default: 'tenant' })
  origin: AgentOrigin;

  @Column({ type: 'varchar', length: 20, default: 'custom' })
  kind: AgentKind;

  @Column({ type: 'varchar', length: 10, default: 'active' })
  status: AgentStatus;

  @Column({ type: 'varchar', length: 20, default: 'ci' })
  source: AgentSource;

  /** Sample prompts shown by the client when selecting an agent (up to six). */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  starters: string[];

  /** "Current" pointer: published version; `null` if not yet published. */
  @Column({ type: 'int', nullable: true })
  currentVersion: number | null;

  /** Canonical SHA-256 of the platform bundle (instructions + skills + manifest) for idempotent releases. */
  @Column({ type: 'varchar', length: 64, nullable: true })
  platformSpecSha256: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

/** Immutable spec version: rows cannot be updated (database trigger). */
@Entity({ name: 'agent_version' })
@Unique(['agent', 'version'])
export class AgentVersion {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => Agent, { nullable: false, onDelete: 'CASCADE' })
  agent: Agent;

  @Column({ type: 'int' })
  version: number;

  /** Spec as uploaded (after version assignment) — served byte-for-byte identically. */
  @Column({ type: 'text' })
  spec: string;

  /** Who uploaded: `user:42` or `technical:ci`. */
  @Column({ type: 'varchar', length: 200 })
  uploadedBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

export type DraftState = 'draft' | 'review';

/** Draft texts: instructions and skills by name. Written to S3 only on publish. */
export interface DraftTexts {
  instructions: string;
  skills: Record<string, string>;
}

/** Fields not in the core spec: title, description, sample prompts, run roles. */
export interface DraftMeta {
  title: string;
  description: string;
  starters: string[];
  run: string[];
}

/**
 * Agent draft in the builder (agent-builder, "Agent draft"): at most one per agent,
 * invisible to runtime. `revision` increments on every save — optimistic locking.
 */
@Entity({ name: 'agent_draft' })
export class AgentDraft {
  @PrimaryColumn({ type: 'varchar', length: 100 })
  agentId: string;

  /** Spec without version number or text references: assigned on publish. */
  @Column({ type: 'jsonb' })
  spec: Record<string, unknown>;

  @Column({ type: 'jsonb' })
  texts: DraftTexts;

  @Column({ type: 'jsonb' })
  meta: DraftMeta;

  @Column({ type: 'varchar', length: 10, default: 'draft' })
  state: DraftState;

  @Column({ type: 'int', default: 1 })
  revision: number;

  /** Base version this draft started from; `null` if the agent has no versions yet. */
  @Column({ type: 'int', nullable: true })
  baseVersion: number | null;

  /** Who submitted for review (`user:42`). */
  @Column({ type: 'varchar', length: 200, nullable: true })
  submittedBy: string | null;

  /** Change note provided when submitting for review. */
  @Column({ type: 'text', nullable: true })
  note: string | null;

  /** Rejection reason from the reviewer. */
  @Column({ type: 'text', nullable: true })
  reviewNote: string | null;

  @Column({ type: 'varchar', length: 200 })
  updatedBy: string;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
