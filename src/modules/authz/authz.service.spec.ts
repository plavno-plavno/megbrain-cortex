import type { DataSource, EntityManager } from 'typeorm';
import type { PolicyVersionService } from '@modules/policy/policy-version.service';
import { AuthzService } from './authz.service';

describe('AuthzService (userId, policyVersion) permission cache', () => {
  it('serves repeated permissionsOfUser calls from cache at unchanged pv and immediately reloads after pv + 1', async () => {
    let pv = 5;
    let dbPermissions = ['agent:run:sales', 'tool:use:web.fetch'];

    const query = jest.fn((sql: string) => {
      if (sql.includes('effective_user_role')) {
        return Promise.resolve(
          dbPermissions.map((permission) => ({ permission })),
        );
      }
      return Promise.resolve([]);
    });

    const m = { query } as unknown as EntityManager;
    const ds = { manager: m } as unknown as DataSource;
    const policy = {
      current: jest.fn(() => Promise.resolve(pv)),
    } as unknown as PolicyVersionService;

    const svc = new AuthzService(ds, policy);

    const first = await svc.permissionsOfUser(42, m);
    const second = await svc.permissionsOfUser(42, m);
    expect(first).toEqual(['agent:run:sales', 'tool:use:web.fetch']);
    expect(second).toEqual(first);
    expect(query).toHaveBeenCalledTimes(1); // Zero repeat SQL at unchanged pv

    // Mutating returned array must not poison cached entry
    first.push('mutated');
    expect(await svc.permissionsOfUser(42, m)).toEqual([
      'agent:run:sales',
      'tool:use:web.fetch',
    ]);
    expect(query).toHaveBeenCalledTimes(1);

    // Role/department mutation increments policyVersion -> immediate cache miss and reload
    pv = 6;
    dbPermissions = ['agent:run:sales', 'agent:run:finance'];
    const afterBump = await svc.permissionsOfUser(42, m);
    expect(afterBump).toEqual(['agent:run:sales', 'agent:run:finance']);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('bounds cache size via LRU eviction when > 2000 unique user entries are inserted', async () => {
    const query = jest.fn(() =>
      Promise.resolve([{ permission: 'tool:use:a' }]),
    );
    const m = { query } as unknown as EntityManager;
    const ds = { manager: m } as unknown as DataSource;
    const policy = {
      current: jest.fn(() => Promise.resolve(1)),
    } as unknown as PolicyVersionService;

    const svc = new AuthzService(ds, policy);
    for (let uid = 1; uid <= 2_050; uid++) {
      await svc.permissionsOfUser(uid, m);
    }
    expect((svc as any).userPermCache.size).toBeLessThanOrEqual(2_000);
  });
});
