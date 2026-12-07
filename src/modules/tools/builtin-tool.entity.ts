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

/** Встроенный инструмент воркеров (tool-registry, «Запись встроенного инструмента»). */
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

  /** Класс риска назначает администратор; без него инструмент не допущен. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  riskClass: RiskClass | null;

  /** Релиз воркеров, впервые зарегистрировавший инструмент. */
  @Column({ type: 'varchar', length: 200 })
  release: string;

  @CreateDateColumn({ type: 'timestamptz' })
  registeredAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

export const toolKey = (t: Pick<BuiltinTool, 'name' | 'version'>) =>
  `${t.name}@${t.version}`;
