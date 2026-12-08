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
/** Откуда приходят версии: из CI или из конструктора в консоли (design agent-builder, решение 6). */
export type AgentSource = 'ci' | 'builder';

/** Агент клиента (agent-catalog, «Агент и его версии»). */
@Entity({ name: 'agent' })
export class Agent {
  /** Имя агента из спеки (`supplier-monitor`). */
  @PrimaryColumn({ type: 'varchar', length: 100 })
  id: string;

  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ type: 'text', default: '' })
  description: string;

  /** Ответственный владелец-человек. */
  @ManyToOne(() => User, { nullable: false, onDelete: 'RESTRICT' })
  owner: User;

  @Column({ type: 'varchar', length: 10, default: 'active' })
  status: AgentStatus;

  @Column({ type: 'varchar', length: 10, default: 'ci' })
  source: AgentSource;

  /** Примеры запросов, которые клиент показывает при выборе агента (до шести). */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  starters: string[];

  /** Указатель «текущая»: опубликованная версия; `null` — ещё не публиковался. */
  @Column({ type: 'int', nullable: true })
  currentVersion: number | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

/** Неизменяемая версия спеки: строки не обновляются (триггер в базе). */
@Entity({ name: 'agent_version' })
@Unique(['agent', 'version'])
export class AgentVersion {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => Agent, { nullable: false, onDelete: 'CASCADE' })
  agent: Agent;

  @Column({ type: 'int' })
  version: number;

  /** Спека как загружена (после присвоения номера) — отдаётся побайтно одинаково. */
  @Column({ type: 'text' })
  spec: string;

  /** Кто загрузил: `user:42` или `technical:ci`. */
  @Column({ type: 'varchar', length: 200 })
  uploadedBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

export type DraftState = 'draft' | 'review';

/** Тексты черновика: инструкции и навыки по имени. В S3 пишутся только при публикации. */
export interface DraftTexts {
  instructions: string;
  skills: Record<string, string>;
}

/** То, чего нет в спеке core: название, описание, примеры запросов, роли запуска. */
export interface DraftMeta {
  title: string;
  description: string;
  starters: string[];
  run: string[];
}

/**
 * Черновик агента в конструкторе (agent-builder, «Черновик агента»): не больше одного у агента,
 * runtime его не видит. `revision` растёт при каждом сохранении — оптимистическая блокировка.
 */
@Entity({ name: 'agent_draft' })
export class AgentDraft {
  @PrimaryColumn({ type: 'varchar', length: 100 })
  agentId: string;

  /** Спека без номера версии и ссылок на тексты: их назначает публикация. */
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

  /** От какой версии начат; `null` — у агента ещё нет версий. */
  @Column({ type: 'int', nullable: true })
  baseVersion: number | null;

  /** Кто отправил на проверку (`user:42`). */
  @Column({ type: 'varchar', length: 200, nullable: true })
  submittedBy: string | null;

  /** Заметка об изменении, данная при отправке на проверку. */
  @Column({ type: 'text', nullable: true })
  note: string | null;

  /** Причина отклонения проверяющим. */
  @Column({ type: 'text', nullable: true })
  reviewNote: string | null;

  @Column({ type: 'varchar', length: 200 })
  updatedBy: string;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
