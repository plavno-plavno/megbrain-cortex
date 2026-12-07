import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

/** Назначение ключа: сессионный токен и токен полномочий подписываются разными ключами (design, решение 3). */
export type KeyPurpose = 'session' | 'capability';

/**
 * Ключ подписи ES256. Закрытая часть хранится зашифрованной ключом установки (`CORTEX_KEY_ENCRYPTION_KEY`).
 * Ключ, выведенный из подписи (`retiredAt`), остаётся в JWKS, пока не истекут подписанные им токены.
 */
@Entity({ name: 'signing_key' })
@Index(['purpose', 'retiredAt'])
export class SigningKey {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  kid: string;

  @Column({ type: 'varchar', length: 16 })
  purpose: KeyPurpose;

  /** Открытый ключ в формате JWK (без `d`). */
  @Column({ type: 'jsonb' })
  publicJwk: Record<string, string>;

  /** PKCS#8 PEM, зашифрованный AES-256-GCM: `iv.tag.ciphertext` в base64. */
  @Column({ type: 'text' })
  privateKeyEnc: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  retiredAt: Date | null;
}
