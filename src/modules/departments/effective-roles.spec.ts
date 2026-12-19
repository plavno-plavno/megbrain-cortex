import type { EntityManager } from 'typeorm';
import { RoleEntity } from '@modules/role/entities/role.entity';
import type { User } from '@usersModule/entities/user.entity';
import {
  attachEffectiveRoles,
  clearEffectiveRolesCache,
  getEffectiveRolesCacheSize,
  MAX_EFFECTIVE_ROLES_CACHE,
} from './effective-roles';

describe('effective-roles (userId, policyVersion) cache', () => {
  beforeEach(() => {
    clearEffectiveRolesCache();
  });

  it('caches effective roles (direct + department) at unchanged pv and reloads immediately on pv + 1', async () => {
    let pv = 10;
    let roleIds = [1, 2];
    const roleMap = new Map<number, RoleEntity>([
      [
        1,
        {
          id: 1,
          name: 'analyst',
          permission: [{ description: 'admin:users:read' }],
        } as unknown as RoleEntity,
      ],
      [
        2,
        {
          id: 2,
          name: 'dept-viewer',
          permission: [{ description: 'admin:agents:read' }],
        } as unknown as RoleEntity,
      ],
      [
        3,
        {
          id: 3,
          name: 'superuser',
          permission: [],
        } as unknown as RoleEntity,
      ],
    ]);

    const query = jest.fn((sql: string) => {
      if (sql.includes('policy_version')) {
        return Promise.resolve([{ value: String(pv) }]);
      }
      if (sql.includes('effective_user_role')) {
        return Promise.resolve(roleIds.map((roleId) => ({ roleId })));
      }
      return Promise.resolve([]);
    });
    const findRoles = jest.fn(() =>
      Promise.resolve(
        roleIds
          .map((id) => roleMap.get(id))
          .filter((r): r is RoleEntity => Boolean(r)),
      ),
    );
    const m = {
      query,
      getRepository: jest.fn(() => ({ find: findRoles })),
    } as unknown as EntityManager;

    // Works even when user.roles and user.department are NOT loaded (no eager cascades!)
    const u1 = { id: 7 } as User;
    await attachEffectiveRoles(m, u1);
    expect(u1.effectiveRoles?.map((r) => r.name)).toEqual([
      'analyst',
      'dept-viewer',
    ]);

    const u2 = { id: 7 } as User;
    await attachEffectiveRoles(m, u2);
    expect(u2.effectiveRoles?.map((r) => r.name)).toEqual([
      'analyst',
      'dept-viewer',
    ]);
    // Zero repeat queries to effective_user_role or RoleEntity while pv is unchanged
    expect(
      query.mock.calls.filter(([s]) =>
        String(s).includes('effective_user_role'),
      ),
    ).toHaveLength(1);
    expect(findRoles).toHaveBeenCalledTimes(1);

    // Increment pv -> immediate reload reflects newly granted role
    pv = 11;
    roleIds = [1, 3];
    const u3 = { id: 7 } as User;
    await attachEffectiveRoles(m, u3);
    expect(u3.effectiveRoles?.map((r) => r.name)).toEqual([
      'analyst',
      'superuser',
    ]);
    expect(
      query.mock.calls.filter(([s]) =>
        String(s).includes('effective_user_role'),
      ),
    ).toHaveLength(2);
    expect(findRoles).toHaveBeenCalledTimes(2);
  });

  it('caps cache size at MAX_EFFECTIVE_ROLES_CACHE', async () => {
    const query = jest.fn(() => Promise.resolve([]));
    const m = {
      query,
      getRepository: jest.fn(() => ({ find: jest.fn().mockResolvedValue([]) })),
    } as unknown as EntityManager;

    for (let uid = 1; uid <= MAX_EFFECTIVE_ROLES_CACHE + 20; uid++) {
      await attachEffectiveRoles(m, { id: uid } as User, 1);
    }
    expect(getEffectiveRolesCacheSize()).toBeLessThanOrEqual(
      MAX_EFFECTIVE_ROLES_CACHE,
    );
  });
});
