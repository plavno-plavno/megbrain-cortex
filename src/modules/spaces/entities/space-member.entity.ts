import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Space } from './space.entity';

export type SpaceSubjectType = 'user';
export type SpaceRole = 'owner' | 'editor' | 'viewer';

@Entity({ name: 'space_member' })
@Unique('UQ_space_member_subject', ['spaceId', 'subjectType', 'subjectId'])
@Index('IDX_space_member_subject', ['subjectType', 'subjectId'])
export class SpaceMember {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'space_id', type: 'varchar', length: 64 })
  spaceId: string;

  @ManyToOne(() => Space, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'space_id' })
  space: Space;

  @Column({
    name: 'subject_type',
    type: 'varchar',
    length: 16,
    default: 'user',
  })
  subjectType: SpaceSubjectType;

  @Column({ name: 'subject_id', type: 'int' })
  subjectId: number;

  @Column({ type: 'varchar', length: 16 })
  role: SpaceRole;

  @Column({ name: 'added_by', type: 'varchar', length: 200 })
  addedBy: string;

  @CreateDateColumn({ name: 'added_at', type: 'timestamptz' })
  addedAt: Date;
}
