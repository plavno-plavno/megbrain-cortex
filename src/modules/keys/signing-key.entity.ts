import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

/** Key purpose: session tokens and capability tokens are signed with different keys (design, decision 3). */
export type KeyPurpose = 'session' | 'capability';

/**
 * ES256 signing key. The private part is stored encrypted with the installation key (`CORTEX_KEY_ENCRYPTION_KEY`).
 * A key retired from signing (`retiredAt`) remains in JWKS until all tokens signed by it expire.
 */
@Entity({ name: 'signing_key' })
@Index(['purpose', 'retiredAt'])
export class SigningKey {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  kid: string;

  @Column({ type: 'varchar', length: 16 })
  purpose: KeyPurpose;

  /** Public key in JWK format (without `d`). */
  @Column({ type: 'jsonb' })
  publicJwk: Record<string, string>;

  /** PKCS#8 PEM encrypted with AES-256-GCM: `iv.tag.ciphertext` in base64. */
  @Column({ type: 'text' })
  privateKeyEnc: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  retiredAt: Date | null;
}
