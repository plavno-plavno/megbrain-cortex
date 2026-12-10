/* eslint-disable @typescript-eslint/require-await -- заглушки репозиториев TypeORM асинхронны по контракту */
import { RolesSeedService } from './roles-seed.service';

// Задача 3.4: сид досыпает типовым ролям права новых маршрутов и не возвращает снятые администратором.
type P = { id: number; description: string };
function repos(
  perms: P[],
  roles: Record<string, { permission: P[]; seededPermissions: string[] }>,
) {
  const saved: unknown[] = [];
  const roleRepo = {
    createQueryBuilder: () => ({
      insert: () => ({
        into: () => ({
          values: () => ({
            orIgnore: () => ({ execute: async () => undefined }),
          }),
        }),
      }),
    }),
    save: async (x: unknown) => void saved.push(x),
    create: (x: unknown) => x,
    findOne: async ({ where }: { where: { name: string } }) =>
      roles[where.name] ? { name: where.name, ...roles[where.name] } : null,
    update: async () => undefined,
    query: async () => undefined,
  };
  const permRepo = {
    find: async ({
      where,
    }: {
      where?: { isDefault?: boolean; description?: { _value: unknown } };
    } = {}) => {
      if (!where) return perms;
      if (where.isDefault) return [];
      const v = where.description?._value;
      if (typeof v === 'string')
        return perms.filter((p) => p.description.startsWith('admin:'));
      return perms.filter((p) => (v as string[]).includes(p.description));
    },
  };
  return {
    svc: new RolesSeedService(roleRepo as never, permRepo as never),
    saved,
  };
}

describe('сид типовых ролей', () => {
  const p = (id: number, description: string) => ({ id, description });
  it('новый маршрут: офицер безопасности получает его право, снятое администратором не возвращается', async () => {
    const perms = [
      p(1, 'admin:devices:revoke'),
      p(2, 'admin:users:disable'),
      p(3, 'admin:audit:read'),
    ];
    const roles = Object.fromEntries(
      ['employee', 'agent-author', 'unit-head', 'client-admin'].map((n) => [
        n,
        {
          permission: [] as P[],
          seededPermissions: perms.map((x) => x.description),
        },
      ]),
    );
    // Администратор снял admin:devices:revoke; admin:users:disable появился только сейчас.
    roles['security-officer'] = {
      permission: [p(3, 'admin:audit:read')],
      seededPermissions: ['admin:devices:revoke', 'admin:audit:read'],
    };
    const { svc, saved } = repos(perms, roles);
    await svc.run();
    const officer = saved.find(
      (x) => (x as { name?: string }).name === 'security-officer',
    ) as { permission: P[]; seededPermissions: string[] };
    expect(officer.permission.map((x) => x.description).sort()).toEqual([
      'admin:audit:read',
      'admin:users:disable',
    ]);
    expect(officer.seededPermissions).toContain('admin:users:disable');
  });

  it('observability: security-officer и client-admin получают admin:runs:read и admin:runs:stop, unit-head — нет', async () => {
    const perms = [
      p(1, 'admin:users:read'),
      p(2, 'admin:users:read-one'),
      p(3, 'admin:departments:read'),
      p(4, 'admin:devices:read'),
      p(5, 'admin:runs:read'),
      p(6, 'admin:runs:stop'),
    ];
    const roles: Record<
      string,
      { permission: P[]; seededPermissions: string[] }
    > = {
      employee: { permission: [], seededPermissions: [] },
      'agent-author': { permission: [], seededPermissions: [] },
      'unit-head': {
        permission: perms.slice(0, 4),
        seededPermissions: perms.slice(0, 4).map((x) => x.description),
      },
      'client-admin': {
        permission: perms.slice(0, 4),
        seededPermissions: perms.slice(0, 4).map((x) => x.description),
      },
      'security-officer': {
        permission: [perms[0], perms[1]],
        seededPermissions: ['admin:users:read', 'admin:users:read-one'],
      },
    };
    const { svc, saved } = repos(perms, roles);
    await svc.run();

    const officer = saved.find(
      (x) => (x as { name?: string }).name === 'security-officer',
    ) as { permission: P[] };
    expect(officer.permission.map((x) => x.description)).toEqual(
      expect.arrayContaining(['admin:runs:read', 'admin:runs:stop']),
    );

    const admin = saved.find(
      (x) => (x as { name?: string }).name === 'client-admin',
    ) as { permission: P[] };
    expect(admin.permission.map((x) => x.description)).toEqual(
      expect.arrayContaining(['admin:runs:read', 'admin:runs:stop']),
    );

    expect(
      saved.find((x) => (x as { name?: string }).name === 'unit-head'),
    ).toBeUndefined();
  });

  it('collaborative-spaces: employee получает space:create, security-officer — admin:spaces:read, client-admin — все права', async () => {
    const perms = [
      p(1, 'space:create'),
      p(2, 'admin:spaces:read'),
      p(3, 'admin:spaces:manage'),
      p(4, 'admin:users:read'),
    ];
    const roles: Record<
      string,
      { permission: P[]; seededPermissions: string[] }
    > = {
      employee: { permission: [], seededPermissions: [] },
      'agent-author': { permission: [], seededPermissions: [] },
      'unit-head': { permission: [], seededPermissions: [] },
      'client-admin': { permission: [], seededPermissions: [] },
      'security-officer': { permission: [], seededPermissions: [] },
    };
    const { svc, saved } = repos(perms, roles);
    await svc.run();

    const emp = saved.find(
      (x) => (x as { name?: string }).name === 'employee',
    ) as { permission: P[] };
    expect(emp.permission.map((x) => x.description)).toEqual(['space:create']);

    const officer = saved.find(
      (x) => (x as { name?: string }).name === 'security-officer',
    ) as { permission: P[] };
    expect(officer.permission.map((x) => x.description)).toContain(
      'admin:spaces:read',
    );
    expect(officer.permission.map((x) => x.description)).not.toContain(
      'admin:spaces:manage',
    );

    const admin = saved.find(
      (x) => (x as { name?: string }).name === 'client-admin',
    ) as { permission: P[] };
    expect(admin.permission.map((x) => x.description)).toEqual(
      expect.arrayContaining([
        'space:create',
        'admin:spaces:read',
        'admin:spaces:manage',
      ]),
    );
  });
});
