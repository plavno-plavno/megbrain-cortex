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
import { Agent } from '@modules/agents/agent.entity';
import { Space } from './space.entity';

@Entity({ name: 'space_agent' })
@Unique('UQ_space_agent_unique', ['spaceId', 'agentId'])
@Index('IDX_space_agent_agent_id', ['agentId'])
export class SpaceAgent {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'space_id', type: 'varchar', length: 64 })
  spaceId: string;

  @ManyToOne(() => Space, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'space_id' })
  space: Space;

  @Column({ name: 'agent_id', type: 'varchar', length: 100 })
  agentId: string;

  @ManyToOne(() => Agent, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'agent_id' })
  agent: Agent;

  @Column({ name: 'added_by', type: 'varchar', length: 200 })
  addedBy: string;

  @CreateDateColumn({ name: 'added_at', type: 'timestamptz' })
  addedAt: Date;
}
