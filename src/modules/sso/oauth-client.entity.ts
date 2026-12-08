import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/** Динамически зарегистрированный публичный OAuth-клиент (RFC 7591): MCP-клиенты вроде Claude Code. */
@Entity({ name: 'oauth_client' })
export class OAuthClientEntity {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  id: string;

  @Column({ type: 'varchar', length: 200 })
  name: string;

  @Column({ type: 'jsonb' })
  redirectUris: string[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  lastUsedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;
}

/** Согласие пользователя на доступ клиента: запоминается, экран не показывается повторно. */
@Entity({ name: 'oauth_consent' })
export class OAuthConsentEntity {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  clientId: string;

  @PrimaryColumn({ type: 'int' })
  userId: number;

  @CreateDateColumn({ type: 'timestamptz' })
  grantedAt: Date;
}
