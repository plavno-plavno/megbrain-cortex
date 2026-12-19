import {
  Injectable,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  KeyObject,
  randomBytes,
} from 'node:crypto';
import jwt from 'jsonwebtoken';
import { DataSource, IsNull } from 'typeorm';
import { AllConfigType } from '@config/config.type';
import {
  CAPABILITY_TOKEN_AUDIENCE,
  SESSION_TOKEN_AUDIENCE,
  TOKEN_ALG,
} from '@megabrain/contracts/cortex';
import { KeyPurpose, SigningKey } from './signing-key.entity';

export const AUDIENCE: Record<KeyPurpose, string> = {
  session: SESSION_TOKEN_AUDIENCE,
  capability: CAPABILITY_TOKEN_AUDIENCE,
};

/** Public key in JWKS. */
export interface PublicJwk {
  kty: string;
  crv: string;
  x: string;
  y: string;
  kid: string;
  alg: string;
  use: 'sig';
}

interface CachedKeyMaterial {
  privateKey?: KeyObject;
  publicKey: KeyObject;
  publicPem: string;
}

/**
 * Token signing keys (task 2.6): ES256, separate keys for session tokens and capability tokens,
 * JWKS publication, and key rotation without invalidating unexpired tokens.
 */
@Injectable()
export class KeysService implements OnModuleInit {
  private readonly kek: Buffer;
  private readonly maxTtlSec: number;
  private cache: { at: number; keys: SigningKey[] } | undefined;
  private readonly materialCache = new Map<string, CachedKeyMaterial>();

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    config: ConfigService<AllConfigType>,
  ) {
    const c = config.getOrThrow('cortex', { infer: true });
    this.kek = Buffer.from(c.keyEncryptionKey, 'base64');
    this.maxTtlSec = Math.max(c.sessionTokenTtlSec, c.capabilityTokenTtlSec);
  }

  async onModuleInit(): Promise<void> {
    await this.ensureActive('session');
    await this.ensureActive('capability');
  }

  /** Sign claims with the active key for the given purpose; `aud` and `iat`/`exp` are set by the caller. */
  async sign(purpose: KeyPurpose, claims: object): Promise<string> {
    const key = await this.active(purpose);
    return jwt.sign(claims, this.getPrivateKey(key), {
      algorithm: TOKEN_ALG,
      keyid: key.kid,
    });
  }

  /**
   * Verify a token for `purpose`: signature with a key of that purpose (by `kid`), `aud`, and expiration.
   * A token of another purpose fails: its `kid` is not in this set and `aud` differs.
   */
  async verify<T extends object = Record<string, unknown>>(
    purpose: KeyPurpose,
    token: string,
    opts: { ignoreExpiration?: boolean } = {},
  ): Promise<T> {
    const decoded = jwt.decode(token, { complete: true });
    const kid = decoded?.header?.kid;
    if (!kid) throw new UnauthorizedException('token without kid');
    const key = (await this.published()).find(
      (k) => k.kid === kid && k.purpose === purpose,
    );
    if (!key) throw new UnauthorizedException('unknown signing key');
    try {
      return jwt.verify(token, this.publicKey(key), {
        algorithms: [TOKEN_ALG],
        audience: AUDIENCE[purpose],
        ignoreExpiration: opts.ignoreExpiration ?? false,
      }) as T;
    } catch (e) {
      throw new UnauthorizedException((e as Error).message);
    }
  }

  /** Public key for a purpose by `kid`; `undefined` if the key belongs to another purpose or is retired. */
  async publicKeyFor(
    purpose: KeyPurpose,
    kid: string,
  ): Promise<KeyObject | undefined> {
    const key = (await this.published()).find(
      (k) => k.kid === kid && k.purpose === purpose,
    );
    return key ? this.publicKey(key) : undefined;
  }

  /** Cached SPKI PEM public key for a purpose by `kid` (for passport-jwt and MCP verification). */
  async publicPemFor(
    purpose: KeyPurpose,
    kid: string,
  ): Promise<string | undefined> {
    const key = (await this.published()).find(
      (k) => k.kid === kid && k.purpose === purpose,
    );
    return key ? this.getMaterial(key).publicPem : undefined;
  }

  /** Public keys for `/.well-known/jwks.json`: active and retired keys while at least one of their tokens is still valid. */
  async jwks(): Promise<{ keys: PublicJwk[] }> {
    return {
      keys: (await this.published()).map((k) => ({
        ...(k.publicJwk as { kty: string; crv: string; x: string; y: string }),
        kid: k.kid,
        alg: TOKEN_ALG,
        use: 'sig',
      })),
    };
  }

  /** Purpose key rotation: the new key starts signing while the previous one remains in JWKS. */
  async rotate(purpose: KeyPurpose): Promise<string> {
    const kid = await this.ds.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `signing_key:${purpose}`,
      ]);
      await m.update(
        SigningKey,
        { purpose, retiredAt: IsNull() },
        { retiredAt: new Date() },
      );
      const k = this.generate(purpose);
      await m.insert(SigningKey, k);
      return k.kid;
    });
    this.invalidateCache();
    return kid;
  }

  private async ensureActive(purpose: KeyPurpose): Promise<void> {
    await this.ds.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `signing_key:${purpose}`,
      ]);
      const n = await m.count(SigningKey, {
        where: { purpose, retiredAt: IsNull() },
      });
      if (n === 0) await m.insert(SigningKey, this.generate(purpose));
    });
    this.invalidateCache();
  }

  private invalidateCache(): void {
    this.cache = undefined;
    this.materialCache.clear();
  }

  private async active(purpose: KeyPurpose): Promise<SigningKey> {
    const k = (await this.published())
      .filter((x) => x.purpose === purpose && x.retiredAt === null)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (!k) throw new Error(`no active ${purpose} key`);
    return k;
  }

  private async published(): Promise<SigningKey[]> {
    const now = Date.now();
    if (this.cache && now - this.cache.at < 30_000) return this.cache.keys;
    const all = await this.ds.getRepository(SigningKey).find();
    // A retired key remains published for the maximum token lifetime (plus a one-minute margin).
    const keys = all.filter(
      (k) =>
        k.retiredAt === null ||
        k.retiredAt.getTime() + (this.maxTtlSec + 60) * 1000 > now,
    );
    this.materialCache.clear();
    this.cache = { at: now, keys };
    return keys;
  }

  private getMaterial(k: SigningKey): CachedKeyMaterial {
    let entry = this.materialCache.get(k.kid);
    if (!entry) {
      const publicKey = createPublicKey({ key: k.publicJwk, format: 'jwk' });
      const publicPem = publicKey.export({
        format: 'pem',
        type: 'spki',
      }) as string;
      entry = { publicKey, publicPem };
      this.materialCache.set(k.kid, entry);
    }
    return entry;
  }

  private getPrivateKey(k: SigningKey): KeyObject {
    const entry = this.getMaterial(k);
    if (!entry.privateKey) {
      entry.privateKey = createPrivateKey(this.decrypt(k.privateKeyEnc));
    }
    return entry.privateKey;
  }

  private publicKey(k: SigningKey): KeyObject {
    return this.getMaterial(k).publicKey;
  }

  private generate(purpose: KeyPurpose): SigningKey {
    const { privateKey, publicKey } = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
    });
    const jwk = publicKey.export({ format: 'jwk' }) as Record<string, string>;
    const k = new SigningKey();
    k.kid = `${purpose}-${randomBytes(9).toString('base64url')}`;
    k.purpose = purpose;
    k.publicJwk = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
    k.privateKeyEnc = this.encrypt(
      privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
    );
    k.retiredAt = null;
    return k;
  }

  private encrypt(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.kek, iv);
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), data]
      .map((b) => b.toString('base64'))
      .join('.');
  }

  private decrypt(enc: string): string {
    const [iv, tag, data] = enc.split('.').map((s) => Buffer.from(s, 'base64'));
    const d = createDecipheriv('aes-256-gcm', this.kek, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString('utf8');
  }
}
