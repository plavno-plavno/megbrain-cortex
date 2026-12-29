import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

export interface ConnectorPolicy {
  account: boolean;
  bot: boolean;
  allowAccountSharing: boolean;
  externalModels: boolean;
  historyDays: number;
}

@Entity('connector_policy')
export class ConnectorSettings {
  @PrimaryColumn({ type: 'text' }) tenant: string;
  @Column({ type: 'jsonb' }) rules: ConnectorPolicy;
}

@Entity('connector_source')
@Index(['tenant', 'owner', 'audience'])
export class ConnectorSource {
  @PrimaryColumn('uuid') id: string;
  @Column('text') tenant: string;
  @Column('text') owner: string;
  @Column('text') audience: string;
  @Column('text') connection: string;
  @Column('text') mode: 'account' | 'bot';
  @Column('text') telegramUser: string;
  @Column('text') chat: string;
  @Column({ type: 'text', array: true, default: () => "'{}'" }) media: string[];
  @Column('int') days: number;
  @Column('timestamptz') since: Date;
  @Column('text') state:
    | 'pending'
    | 'active'
    | 'paused'
    | 'revoked'
    | 'deleted';
  @Column({ type: 'uuid', nullable: true }) permit: string | null;
  @Column({ type: 'timestamptz', nullable: true }) until: Date | null;
  @Column({ type: 'jsonb', nullable: true, select: false }) evidence: {
    provider: string;
    participants: string;
    purpose: 'telegram-context';
    externalModels: boolean;
  } | null;
  @Column({ default: false }) externalModels: boolean;
}
