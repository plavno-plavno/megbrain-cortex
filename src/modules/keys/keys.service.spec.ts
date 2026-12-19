import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { DataSource, EntityManager } from 'typeorm';
import {
  CAPABILITY_TOKEN_AUDIENCE,
  SESSION_TOKEN_AUDIENCE,
  TOKEN_ALG,
} from '@megabrain/contracts/cortex';
import type { AllConfigType } from '@config/config.type';
import { KeysService } from './keys.service';
import { KeyPurpose, SigningKey } from './signing-key.entity';

describe('KeysService key material caching & rotation', () => {
  function makeHarness() {
    const rows: SigningKey[] = [];
    let tick = Date.now();

    const manager = {
      query: jest.fn().mockResolvedValue([]),
      count: jest.fn(
        (_entity: unknown, opts: { where: { purpose: KeyPurpose } }) =>
          Promise.resolve(
            rows.filter(
              (r) => r.purpose === opts.where.purpose && r.retiredAt === null,
            ).length,
          ),
      ),
      update: jest.fn(
        (
          _entity: unknown,
          where: { purpose: KeyPurpose },
          patch: { retiredAt: Date },
        ) => {
          for (const r of rows) {
            if (r.purpose === where.purpose && r.retiredAt === null) {
              r.retiredAt = patch.retiredAt;
            }
          }
          return Promise.resolve();
        },
      ),
      insert: jest.fn((_entity: unknown, key: SigningKey) => {
        key.createdAt = new Date((tick += 1000));
        rows.push(key);
        return Promise.resolve();
      }),
    } as unknown as EntityManager;

    const find = jest.fn(() => Promise.resolve([...rows]));
    const ds = {
      transaction: jest.fn(async (fn: (m: EntityManager) => Promise<unknown>) =>
        fn(manager),
      ),
      getRepository: jest.fn(() => ({ find })),
    } as unknown as DataSource;

    const kek = randomBytes(32).toString('base64');
    const config = {
      getOrThrow: jest.fn(() => ({
        keyEncryptionKey: kek,
        sessionTokenTtlSec: 3600,
        capabilityTokenTtlSec: 300,
      })),
    } as unknown as ConfigService<AllConfigType>;

    const svc = new KeysService(ds, config);
    return { svc, rows, find };
  }

  it('caches decrypted private KeyObject, public KeyObject, and SPKI PEM per kid', async () => {
    const { svc } = makeHarness();
    await svc.onModuleInit();

    const decryptSpy = jest.spyOn(svc as any, 'decrypt');
    const getMaterialSpy = jest.spyOn(svc as any, 'getMaterial');

    const tok1 = await svc.sign('capability', {
      aud: CAPABILITY_TOKEN_AUDIENCE,
      sub: 'user:1',
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    const tok2 = await svc.sign('capability', {
      aud: CAPABILITY_TOKEN_AUDIENCE,
      sub: 'user:2',
      exp: Math.floor(Date.now() / 1000) + 300,
    });

    // Private key decrypted only once across multiple sign() calls for the same kid
    expect(decryptSpy).toHaveBeenCalledTimes(1);

    const kid = jwt.decode(tok1, { complete: true })?.header?.kid as string;
    expect(kid).toBeTruthy();

    const pub1 = await svc.publicKeyFor('capability', kid);
    const pub2 = await svc.publicKeyFor('capability', kid);
    expect(pub1).toBeDefined();
    expect(pub1).toBe(pub2); // Exact cached KeyObject instance

    const pem1 = await svc.publicPemFor('capability', kid);
    const pem2 = await svc.publicPemFor('capability', kid);
    expect(pem1).toMatch(/^-----BEGIN PUBLIC KEY-----/);
    expect(pem1).toBe(pem2);

    // Cross-purpose lookup returns undefined
    expect(await svc.publicPemFor('session', kid)).toBeUndefined();

    // Verify works both through KeysService and directly via cached PEM
    const verified = await svc.verify<{ sub: string }>('capability', tok2);
    expect(verified.sub).toBe('user:2');
    const directVerified = jwt.verify(tok1, pem1!, {
      algorithms: [TOKEN_ALG],
      audience: CAPABILITY_TOKEN_AUDIENCE,
    }) as { sub: string };
    expect(directVerified.sub).toBe('user:1');
    expect(getMaterialSpy).toHaveBeenCalled();
  });

  it('invalidates cached key material immediately on rotate() and signs with the new active key', async () => {
    const { svc } = makeHarness();
    await svc.onModuleInit();

    const tokBefore = await svc.sign('session', {
      aud: SESSION_TOKEN_AUDIENCE,
      sub: 'user:10',
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const oldKid = jwt.decode(tokBefore, { complete: true })?.header
      ?.kid as string;
    const oldPub = await svc.publicKeyFor('session', oldKid);
    expect(oldPub).toBeDefined();

    const newKid = await svc.rotate('session');
    expect(newKid).not.toBe(oldKid);

    // Material cache was cleared on rotate()
    expect((svc as any).materialCache.size).toBe(0);

    const tokAfter = await svc.sign('session', {
      aud: SESSION_TOKEN_AUDIENCE,
      sub: 'user:10',
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const signedKid = jwt.decode(tokAfter, { complete: true })?.header
      ?.kid as string;
    expect(signedKid).toBe(newKid);

    // Both the newly signed token and the pre-rotation token still verify
    expect((await svc.verify<{ sub: string }>('session', tokAfter)).sub).toBe(
      'user:10',
    );
    expect((await svc.verify<{ sub: string }>('session', tokBefore)).sub).toBe(
      'user:10',
    );
  });
});
