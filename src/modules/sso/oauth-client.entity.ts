import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/** Dynamically registered public OAuth client (RFC 7591): MCP clients like Claude Code. */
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

/** User consent for client access: persisted so the consent screen is not shown again. */
@Entity({ name: 'oauth_consent' })
export class OAuthConsentEntity {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  clientId: string;

  @PrimaryColumn({ type: 'int' })
  userId: number;

  @CreateDateColumn({ type: 'timestamptz' })
  grantedAt: Date;
}
