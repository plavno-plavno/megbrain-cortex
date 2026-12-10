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
import { Connection } from '@modules/connections/connection.entity';
import { Space } from './space.entity';

@Entity({ name: 'space_connection' })
@Unique('UQ_space_connection_unique', ['spaceId', 'connectionId'])
@Index('IDX_space_connection_connection_id', ['connectionId'])
export class SpaceConnection {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'space_id', type: 'varchar', length: 64 })
  spaceId: string;

  @ManyToOne(() => Space, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'space_id' })
  space: Space;

  @Column({ name: 'connection_id', type: 'varchar', length: 64 })
  connectionId: string;

  @ManyToOne(() => Connection, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'connection_id' })
  connection: Connection;

  @Column({ name: 'allowed_tools', type: 'text', array: true, nullable: true })
  allowedTools: string[] | null;

  @Column({ name: 'added_by', type: 'varchar', length: 200 })
  addedBy: string;

  @CreateDateColumn({ name: 'added_at', type: 'timestamptz' })
  addedAt: Date;
}
