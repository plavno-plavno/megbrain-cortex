import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * Запись об административном действии (design, решение 11): отключения, отзывы устройств,
 * изменения ролей, публикации. Кто, когда, над чем, основание.
 */
@Entity({ name: 'audit_record' })
@Index(['subjectType', 'subjectId'])
export class AuditRecord {
  @PrimaryGeneratedColumn('increment', { type: 'bigint' })
  id: string;

  @CreateDateColumn({ type: 'timestamptz' })
  at: Date;

  /** Исполнитель: `user:{id}` или `account:{имя}`. */
  @Column({ type: 'varchar', length: 200 })
  actor: string;

  @Column({ type: 'varchar', length: 100 })
  action: string;

  @Column({ type: 'varchar', length: 50 })
  subjectType: string;

  @Column({ type: 'varchar', length: 300 })
  subjectId: string;

  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  details: Record<string, unknown>;
}
