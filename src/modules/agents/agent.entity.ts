import {
  Column,
  CreateDateColumn,
  Entity,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { User } from '@usersModule/entities/user.entity';

export type AgentStatus = 'active' | 'stopped';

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
