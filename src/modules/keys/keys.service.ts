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

/** Публичный ключ в JWKS. */
export interface PublicJwk {
  kty: string;
  crv: string;
  x: string;
  y: string;
  kid: string;
  alg: string;
  use: 'sig';
}

/**
 * Ключи подписи токенов (задача 2.6): ES256, разные ключи для сессионного токена и токена полномочий,
 * публикация по JWKS, смена ключа без недействительности ещё не истёкших токенов.
 */
@Injectable()
export class KeysService implements OnModuleInit {
  private readonly kek: Buffer;
  private readonly maxTtlSec: number;
  private cache: { at: number; keys: SigningKey[] } | undefined;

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

  /** Подписать claims действующим ключом назначения; `aud` и `iat`/`exp` ставит вызывающий. */
  async sign(purpose: KeyPurpose, claims: object): Promise<string> {
    const key = await this.active(purpose);
    return jwt.sign(claims, this.decrypt(key.privateKeyEnc), {
      algorithm: TOKEN_ALG,
      keyid: key.kid,
    });
  }

  /**
   * Проверить токен назначения `purpose`: подпись ключом этого назначения (по `kid`), `aud`, срок.
   * Токен другого назначения не проходит: его `kid` не из этого набора, `aud` другой.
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

  /** Открытый ключ назначения по `kid` (для passport-jwt); `undefined` — ключ не этого назначения или снят. */
  async publicKeyFor(
    purpose: KeyPurpose,
    kid: string,
  ): Promise<KeyObject | undefined> {
    const key = (await this.published()).find(
      (k) => k.kid === kid && k.purpose === purpose,
    );
    return key ? this.publicKey(key) : undefined;
  }

  /** Открытые ключи для `/.well-known/jwks.json`: действующие и выведенные, пока жив хоть один их токен. */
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

  /** Смена ключа назначения: новый ключ начинает подписывать, прежний остаётся в JWKS. */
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
    this.cache = undefined;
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
    this.cache = undefined;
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
    // Выведенный ключ публикуется ещё на максимальный срок жизни токена (с запасом в минуту).
    const keys = all.filter(
      (k) =>
        k.retiredAt === null ||
        k.retiredAt.getTime() + (this.maxTtlSec + 60) * 1000 > now,
    );
    this.cache = { at: now, keys };
    return keys;
  }

  private publicKey(k: SigningKey): KeyObject {
    return createPublicKey({ key: k.publicJwk, format: 'jwk' });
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
